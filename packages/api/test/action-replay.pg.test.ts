import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as store from "@trafficflow/db";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { apiRoutes, createApp } from "@trafficflow/api";
import { makeDeps, seedSession, req, seedMessage } from "./helpers.js";
import type { NeedsActionView } from "@ohmail/wire";

const app = createApp(apiRoutes);
let owned: OwnedDb;
describe.skipIf(!(await realPgAvailable()))("Action press replay", () => {
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    owned = makeOwnedDb(PG_TEST_URL);
  });
  afterAll(async () => { await owned?.close(); });

  it.each(["done", "off"])("keeps the original %s Undo through a lost response and concurrent retries", async kind => {
    const now = new Date();
    const { db, deps } = await makeDeps(now, {}, { db: owned.db });
    const { accountId, token } = await seedSession(db, { now });
    await db.update(store.accounts).set({ aiEnabled: true }).where(eq(store.accounts.id, accountId));
    const send = (edit: unknown, key = randomUUID()) => app.handle(req("PATCH", "/account/screening", {
      bearer: token, headers: { "Idempotency-Key": key }, body: JSON.stringify({ needsActionEdit: edit, compact: true }),
    }), { ...deps, session: null, idempotency: null });
    expect((await send({ kind: "enable", enabled: true })).status).toBe(200);
    const folder = "ohmail/News";
    const { id } = await seedMessage(db, { accountId, folder });
    await db.insert(store.needsActionLetters).values({ accountId, messageId: id, domain: "paper.example", verdict: "pending" });
    await store.recordNeedsActionAnswer(db as never, {
      accountId, messageId: id, yes: true, reason: "Update the card", deadline: null, place: folder,
    });
    const edit = kind === "done" ? { kind: "resolve", outcome: kind, messageId: id } : { kind: "enable", enabled: false };
    const key = randomUUID();
    const recent = vi.spyOn(store, "recentNeedsActionDomains").mockRejectedValueOnce(new Error("recent unavailable"));
    let original: NeedsActionView;
    try {
      const lost = await send(edit, key);
      expect(recent).toHaveBeenCalledOnce();
      expect(lost.status).toBe(200);
      original = await lost.json() as NeedsActionView;
      expect(original.settledAt).toBeTruthy();
    } finally {
      recent.mockRestore();
    }
    expect((await send({ kind: "exclude", value: "other.example" })).status).toBe(200);
    const suggestions = vi.spyOn(store, "recentNeedsActionDomains").mockRejectedValue(new Error("still unavailable"));
    let retries: Response[];
    try {
      retries = await Promise.all([send(edit, key), send(edit, key)]);
      expect(suggestions).toHaveBeenCalledTimes(2);
    } finally {
      suggestions.mockRestore();
    }
    for (const retry of retries) {
      expect(retry.status).toBe(200);
      const view = await retry.json() as NeedsActionView;
      expect(view.settledAt).toBe(original.settledAt);
      expect(view.off).toEqual(original.off);
      expect(view.excluded).toContainEqual({ value: "other.example", learned: false });
    }
    expect((await send({ kind: "enable", enabled: true }, key)).status).toBe(409);
    const undo = kind === "done" ? { kind: "reopen", messageId: id, settledAt: original.settledAt }
      : { kind: "undo_off", ...original.off };
    const keyForUndo = randomUUID();
    const results = await Promise.all([send(undo, keyForUndo), send(undo, keyForUndo)]);
    for (const response of results) {
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ returned: { ids: [id] } });
    }
  });
});
