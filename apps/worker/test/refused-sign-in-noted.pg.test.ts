import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { accounts, bindDb, mailboxes } from "@trafficflow/db";
import { mailboxSignInRefusals } from "@trafficflow/db/cloud";
import { realPgAvailable } from "@trafficflow/db/testing";
import { runtimePg } from "../../../test/support/runtime-pg.js";
import { quarantineSection } from "../src/start/quarantine.js";
import type { WorkerScope } from "../src/start/scope.js";

/**
 * THE WORKER NOTES EACH TRY A PROVIDER REFUSED, at the try's own time, for the mail and the operators' alert about a
 * refused sign-in: as its own locked role, where a plan is metered, and never at the cost of the mailbox's own row.
 */
const PG_UP = await realPgAvailable();
const worker = runtimePg(PG_UP);
const MINUTE = 60_000;
const REFUSED = Object.assign(new Error("no"), { authenticationFailed: true });
const DOWN = Object.assign(new Error("down"), { code: "ECONNREFUSED" });

let lines: string[] = [];
beforeEach(() => { lines = []; });
const say = (event: string) => { lines.push(event); };

async function scene(over: Partial<WorkerScope> = {}, lastSyncAt: Date | null = new Date(Date.now() - 5 * MINUTE)) {
  const [a] = await worker.fixtures.insert(accounts).values({ name: "Brightloom" }).returning();
  const [m] = await worker.fixtures.insert(mailboxes).values({
    accountId: a!.id, provider: "gmail", address: `post-${randomUUID().slice(0, 8)}@brightloom.example`, lastSyncAt,
  }).returning();
  const scope = {
    quarantine: new Map(), retryBaseMs: MINUTE, retryMaxMs: 180 * MINUTE, backoffFor: () => MINUTE, spend: {},
    forAccount: (account: string) => ({ db: bindDb(worker.db, { account }) }),
    noteBlock: () => undefined, readLimited: new Set(), log: { info: say, warn: say, error: say }, ...over,
  } as unknown as WorkerScope;
  quarantineSection(scope);
  const kept = () => worker.fixtures.select().from(mailboxSignInRefusals).where(eq(mailboxSignInRefusals.mailboxId, m!.id));
  const row = async () => (await worker.fixtures.select().from(mailboxes).where(eq(mailboxes.id, m!.id)))[0]!;
  return { scope, id: m!.id, accountId: a!.id, kept, row, fails: (why: unknown) => scope.quarantineMailbox(m!.id, a!.id, why, "attach") };
}

describe.skipIf(!PG_UP)("a refused try is noted", () => {
  it("at its own time: the first starts the refusal, a later one moves only its last", async () => {
    const s = await scene();
    const before = Date.now();
    await s.fails(REFUSED);
    const [first] = await s.kept();
    expect(first!.firstRefusedAt).toEqual((await s.row()).failedAt);
    expect(first!.lastRefusedAt).toEqual(first!.firstRefusedAt);
    expect(first!.firstRefusedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(first!.firstRefusedAt.getTime()).toBeLessThanOrEqual(Date.now());
    await new Promise((r) => setTimeout(r, 5));
    await s.fails(REFUSED);
    const [later, ...more] = await s.kept();
    expect(more).toEqual([]);
    expect(later!.firstRefusedAt).toEqual(first!.firstRefusedAt);
    expect(later!.lastRefusedAt.getTime()).toBeGreaterThan(first!.lastRefusedAt.getTime());
  });

  it("a mailbox renamed or down in between is the same refusal; one that synced in between is another", async () => {
    const s = await scene();
    await s.fails(REFUSED);
    await worker.fixtures.update(mailboxes).set({ status: "connected", errorCode: null, failedAt: null, retryAfter: null, retryCount: 0 })
      .where(eq(mailboxes.id, s.id));
    await s.fails(DOWN);
    await s.fails(REFUSED);
    expect(await s.kept()).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 5));
    const synced = new Date();
    await worker.fixtures.update(mailboxes).set({ status: "connected", errorCode: null, failedAt: null, retryAfter: null, lastSyncAt: synced })
      .where(eq(mailboxes.id, s.id));
    await new Promise((r) => setTimeout(r, 5));
    await s.fails(REFUSED);
    const kept = (await s.kept()).sort((a, b) => a.firstRefusedAt.getTime() - b.firstRefusedAt.getTime());
    expect(kept.map((k) => k.endedAt)).toEqual([synced, null]);
    expect(kept[1]!.firstRefusedAt.getTime()).toBeGreaterThan(synced.getTime());
  });

  it("only the provider's no is noted, only for a write that landed, and only where a plan is metered", async () => {
    const down = await scene();
    await down.fails(DOWN);
    expect(await down.kept()).toEqual([]);
    const gone = await scene();
    await worker.fixtures.update(mailboxes).set({ status: "disabled" }).where(eq(mailboxes.id, gone.id));
    await gone.fails(REFUSED);
    expect(await gone.kept()).toEqual([]);
    const own = await scene({ spend: undefined });
    await own.fails(REFUSED);
    expect([await own.kept(), (await own.row()).errorCode]).toEqual([[], "auth"]);
  });

  it("a note that cannot be written is one line in the log, and the mailbox still waits for its next try", async () => {
    const s = await scene();
    const sql = worker.fixtureSql();
    try {
      await sql.unsafe("alter table mailbox_sign_in_refusals rename to zz_away");
      await s.fails(REFUSED);
    } finally {
      await sql.unsafe("alter table zz_away rename to mailbox_sign_in_refusals");
      await sql.end();
    }
    expect(lines).toContain("refused_sign_in_note_failed");
    expect(await s.row()).toMatchObject({ status: "error", errorCode: "auth", retryCount: 1 });
    expect(s.scope.quarantine.get(s.id)).toMatchObject({ persisted: true });
  });
});
