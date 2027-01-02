import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createApp, apiRoutes } from "@trafficflow/api";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { FIXED_NOW, makeDeps, perRequest, req, seedSession } from "./helpers.js";

const available = await realPgAvailable();

afterEach(() => vi.restoreAllMocks());

it.skipIf(!available)("reserves a mailbox press before the provider login and settles its receipt with the create", async () => {
  await runMigrations(PG_TEST_URL);
  const owned = makeOwnedDb(PG_TEST_URL);
  try {
    const { deps, db } = await makeDeps(FIXED_NOW, {}, { db: owned.db });
    const session = await seedSession(db, { now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
    const key = randomUUID();
    const address = `mailbox-${randomUUID()}@example.test`;
    const app = createApp(apiRoutes);
    const post = (pass: string, port = 993) => app.handle(req("POST", "/mailboxes", {
      bearer: session.token, headers: { "Idempotency-Key": key },
      body: JSON.stringify({ address, provider: "imap", imap: { host: "imap.example.test", port, secure: true, pass } }),
    }), perRequest({ ...deps, session: null, idempotency: null, db }));
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const dial = vi.spyOn(ImapAdapter.prototype, "connect").mockResolvedValue(undefined)
      .mockImplementationOnce(() => {
        started.resolve();
        return release.promise;
      });
    const first = post("fixture-password");
    try {
      await Promise.race([started.promise, first.then((res) => {
        throw new Error(`Create replied before probing: ${res.status}`);
      })]);
      // Changing the secret alone does not change what the server fingerprints.
      const pending = await post("different-fixture-password");
      expect(pending.status).toBe(409);
      expect((await pending.json()).error.code).toBe("idempotency_in_progress");
      const different = await post("fixture-password", 143);
      expect(different.status).toBe(409);
      expect((await different.json()).error.code).toBe("idempotency_replay");
    } finally {
      release.resolve();
      await first;
    }
    const original = await first;
    const replay = await post("fixture-password");
    expect(original.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(await replay.json()).toEqual(await original.json());
    expect(dial).toHaveBeenCalledTimes(1);
  } finally {
    await owned.close();
  }
}, 30_000);
