import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { accounts, mailboxCredentials, mailboxes } from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { throwawayDb } from "@trafficflow/db/testing";
import { StaticKeyProvider, createLogger } from "@trafficflow/core";
import type { FolderSkipPort } from "@trafficflow/core/adapters/imap-types";
import { FakeAdapterFleet } from "../../../packages/organizer/test/_fakeadapter.js";
import type { FolderSkipMode } from "../src/config.js";
import { makeDialHostGuard } from "../src/dial-host-guard.js";
import { startWorkerWithLock } from "../src/index.js";
import { acquireLeaderLock } from "../src/leader-lock.js";

/** `TF_FOLDER_SKIP` reaches the adapter of an attached mailbox, and off hands it nothing at all. */
const KP = StaticKeyProvider.fromSecret(Buffer.alloc(32, 19));
const closers: Array<() => Promise<void>> = [];
const fixture = throwawayDb("folder_skip");
let owned!: ReturnType<typeof makeOwnedDb>;
beforeAll(async () => { await fixture.createFromTemplate(); owned = makeOwnedDb(fixture.url); }, 60_000);
afterEach(async () => { for (const close of closers.splice(0)) await close(); }, 60_000);
afterAll(async () => { await owned?.close(); await fixture.drop(); }, 60_000);

it.each(["off", "shadow", "on"] as const)("TF_FOLDER_SKIP=%s", async (folderSkip: FolderSkipMode) => {
  const accountId = randomUUID();
  const db = owned.db;
  await db.insert(accounts).values({ id: accountId, name: "folder skip" });
  const [box] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "u@skip.example" }).returning();
  const sealed = await KP.encrypt("fixture");
  await db.insert(mailboxCredentials).values({
    mailboxId: box!.id, accountId, transport: "imap", secretEnc: sealed.ciphertext, keyVersion: sealed.keyVersion,
    meta: { host: "imap.skip.example", port: 993, secure: true, user: "u@skip.example" },
  });
  const ports: Array<FolderSkipPort | undefined> = [];
  const fleet = new FakeAdapterFleet();
  const lock = await acquireLeaderLock(fixture.url);
  const worker = await startWorkerWithLock({
    databaseUrl: fixture.url, accountId, keyProvider: KP, pollIntervalMs: 600_000, rosterIntervalMs: 600_000, sentDomain: "trafficflow.test",
    logger: createLogger({ service: "worker", level: "error", sink: () => undefined }),
    adapterFactory: (config, ctx) => { ports.push(ctx.folderSkip); return fleet.factory(config, ctx); },
    dialHostGuard: makeDialHostGuard({ resolve: async () => ["93.184.216.34"] }), folderSkip,
  }, lock!);
  closers.push(() => worker.stop());
  await expect.poll(() => ports.length, { timeout: 20_000 }).toBeGreaterThan(0);
  expect(ports[0]?.mode()).toBe(folderSkip === "off" ? undefined : folderSkip);
}, 40_000);
