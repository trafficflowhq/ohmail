import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { count, eq } from "drizzle-orm";
import {
  accountPass, accounts, contacts, folderState, mailboxCredentials, mailboxes, messages, writePassProgress, type Tx,
} from "@trafficflow/db";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { StaticKeyProvider, type Logger } from "@trafficflow/core";
import { FakeAdapterFleet } from "../../../packages/organizer/test/_fakeadapter.js";
import { type GateReturnMode } from "../src/config.js";
import { startWorker } from "../src/index.js";
import { ISOLATED_DB_RESET_BUDGET_MS, prepareIsolatedDb, truncateAll } from "./_isolateddb.js";

/**
 * `TF_GATE_RETURN` ON THE REAL WORKER'S TAIL. A hundred and twenty held letters of somebody the person
 * knows: the hourly pass lets the first hundred in and the next visit's step the rest, which are the
 * two places the switch stands in front of. Switched off, neither moves one. The one-time repair of the
 * gate (`gateReleasePass`) is behind this account, as behind every account in service: it lets such
 * letters in too, and would answer for both.
 */
const KP = StaticKeyProvider.fromSecret(Buffer.alloc(32, 7));
const LETTERS = 120;
let url = "";
let own: OwnedDb;
let worker: Awaited<ReturnType<typeof startWorker>> | null = null;

beforeAll(async () => {
  url = await prepareIsolatedDb("trafficflow_worker_gate_return");
  own = makeOwnedDb(url);
}, 120_000);
beforeEach(() => truncateAll(url), ISOLATED_DB_RESET_BUDGET_MS);
afterEach(async () => { await worker?.stop(); worker = null; }, ISOLATED_DB_RESET_BUDGET_MS);
afterAll(() => own?.close());

/** A worker over one organized mailbox with the held letters, and how many of them it desires in the Inbox. */
async function serve(gateReturn: GateReturnMode): Promise<{ tails: () => number; letIn: () => Promise<number> }> {
  const accountId = randomUUID();
  await own.db.insert(accounts).values({ id: accountId, name: "gate-return" });
  const [mb] = await own.db.insert(mailboxes).values({
    accountId, provider: "imap", address: `${accountId}@trafficflow.test`, organizerRole: "organizer",
    organizeConsentedAt: new Date(Date.now() - 3_600_000),
  }).returning();
  const enc = await KP.encrypt("pw");
  await own.db.insert(mailboxCredentials).values({
    mailboxId: mb!.id, accountId, transport: "imap", secretEnc: enc.ciphertext, keyVersion: enc.keyVersion,
    meta: { host: "fake.invalid", port: 1143, secure: false, user: "u" },
  });
  await writePassProgress(own.db as unknown as Tx, accountPass("gate_release", accountId), { doneAt: new Date() });
  await own.db.insert(contacts).values({ accountId, address: "mara@orchard.invalid", source: "person" });
  const stored = await own.db.insert(messages).values(Array.from({ length: LETTERS }, (_, n) => ({
    accountId, mailboxId: mb!.id, bodyHash: "h", dedupKey: randomUUID(), subject: `Letter ${n}`,
    fromAddress: "mara@orchard.invalid", date: new Date(), arrivedAt: new Date(), senderCheck: "none",
  }))).returning({ id: messages.id });
  await own.db.insert(folderState).values(stored.map((m) => ({
    accountId, messageId: m.id, desiredFolder: "ohmail/Screener", observedFolder: "ohmail/Screener", lastSetBy: "us" as const,
  })));
  let tails = 0;
  const seen = (event: string): void => { if (event === "cycle_phases") tails++; };
  const log: Logger = { level: "debug", child: () => log, debug: seen, info: seen, warn: () => {}, error: () => {} };
  worker = await startWorker({
    databaseUrl: url, keyProvider: KP, pollIntervalMs: 100, sentDomain: "trafficflow.test", gateReturn,
    adapterFactory: new FakeAdapterFleet().factory, logger: log, maxSyncFailures: 1,
    organizer: { installId: "cloud-test", displayName: "Cloud", staleAfterMs: 60_000 },
  });
  return {
    tails: () => tails,
    letIn: async () => (await own.db.select({ n: count() }).from(folderState).where(eq(folderState.desiredFolder, "INBOX")))[0]!.n,
  };
}

it("on: the pass and then the step let every held letter in", async () => {
  const w = await serve("on");
  await expect.poll(w.letIn, { timeout: 30_000 }).toBe(LETTERS);
}, 60_000);

it("off: the visits go on and no letter moves", async () => {
  const w = await serve("off");
  await expect.poll(w.tails, { timeout: 30_000 }).toBeGreaterThan(4);
  expect(await w.letIn()).toBe(0);
}, 60_000);
