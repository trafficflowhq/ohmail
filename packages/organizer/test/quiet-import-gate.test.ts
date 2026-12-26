import { describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@trafficflow/db/testing";
import { mailboxes, messages } from "@trafficflow/db";
import { inboundQuietPass } from "../src/inbound-quiet.js";

/**
 * The arrival scan is bought only when it can change a verdict: no mailbox eligible to trip and
 * none already in an episode. A roster where every mailbox is disqualified (import unfinished,
 * too young, blocked, never synced, stale sync, or in error) must pay the roster read and no
 * more; recovery for episodes already stamped still runs, blocked or not.
 */

const NOW = new Date("2026-08-29T12:00:00Z");
const daysAgo = (n: number): Date => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);
const hoursAgo = (n: number): Date => new Date(NOW.getTime() - n * 60 * 60 * 1000);

type Db = Awaited<ReturnType<typeof makeTestDb>>;

/** A mailbox that passes every gate unless an opt says otherwise. */
async function addMailbox(
  db: Db,
  accountId: string,
  opts: {
    createdAt?: Date;
    lastSyncAt?: Date | null;
    blockedAt?: Date | null;
    status?: string;
    importDoneAt?: Date | null;
    inboundQuietSince?: Date | null;
  } = {},
) {
  const [mb] = await db
    .insert(mailboxes)
    .values({
      accountId,
      provider: "imap",
      address: `m-${randomUUID()}@example.org`,
      createdAt: opts.createdAt ?? daysAgo(90),
      status: opts.status ?? "connected",
      lastSyncAt: opts.lastSyncAt === undefined ? hoursAgo(1) : opts.lastSyncAt,
      initialImportCompletedAt: opts.importDoneAt === null ? null : (opts.importDoneAt ?? daysAgo(90)),
      syncBlockedSince: opts.blockedAt ?? null,
      inboundQuietSince: opts.inboundQuietSince ?? null,
    })
    .returning();
  return mb;
}

async function addArrival(db: Db, accountId: string, mailboxId: string, when: Date) {
  const dedup = `mid:${randomUUID()}`;
  await db.insert(messages).values({
    accountId,
    mailboxId,
    messageIdHeader: dedup,
    bodyHash: randomUUID(),
    dedupKey: dedup,
    subject: "s",
    fromAddress: "sender@example.org",
    date: when,
    createdAt: when,
    nativeLocator: { folder: "INBOX", ref: "1:1" },
  });
}

const rowOf = async (db: Db, id: string) =>
  (await db.select().from(mailboxes).where(eq(mailboxes.id, id)))[0]!;

describe("quiet import gate — the arrival scan only when a verdict can change", () => {
  it("a roster where every mailbox is disqualified pays the roster read and no more", async () => {
    const db = await makeTestDb();
    let seed = 171;
    const next = () => (seed = (seed * 16807) % 2147483647);
    for (let roster = 0; roster < 12; roster += 1) {
      const accountId = randomUUID();
      const size = 1 + (next() % 4);
      // The six things that hold a trip back, one drawn per mailbox.
      const disqualifiers = [
        { importDoneAt: null },
        { createdAt: daysAgo(6) },
        { blockedAt: daysAgo(1) },
        { lastSyncAt: null },
        { lastSyncAt: hoursAgo(25) },
        { status: "error" },
      ];
      for (let i = 0; i < size; i += 1) {
        const mb = await addMailbox(db, accountId, disqualifiers[next() % disqualifiers.length]!);
        const arrivals = next() % 6;
        for (let a = 0; a < arrivals; a += 1) {
          await addArrival(db, accountId, mb.id, hoursAgo(2));
        }
      }
      const spy = vi.spyOn(db, "select");
      let result;
      let calls = -1;
      try {
        result = await inboundQuietPass(db, NOW, { accountId });
        calls = spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
      expect(calls).toBe(1);
      expect(result).toEqual({ tripped: 0, cleared: 0 });
      const rows = await db.select().from(mailboxes).where(eq(mailboxes.accountId, accountId));
      for (const m of rows) expect(m.inboundQuietSince).toBeNull();
    }
  });

  it("trips the mailbox at exactly one week old and twenty-four hours since sync", async () => {
    const db = await makeTestDb();
    const accountId = randomUUID();
    const quiet = await addMailbox(db, accountId, { createdAt: daysAgo(7), lastSyncAt: hoursAgo(24) });
    const sibling = await addMailbox(db, accountId);
    for (let a = 0; a < 5; a += 1) await addArrival(db, accountId, sibling.id, hoursAgo(2));

    const result = await inboundQuietPass(db, NOW, { accountId });
    expect(result).toEqual({ tripped: 1, cleared: 0 });
    const q = await rowOf(db, quiet.id);
    expect(q.inboundQuietSince).not.toBeNull();
    expect(q.inboundQuietSince.getTime()).toBe(quiet.createdAt.getTime());
    const s = await rowOf(db, sibling.id);
    expect(s.inboundQuietSince).toBeNull();
  });

  it("clears a blocked episode on three genuine arrivals and holds it on two", async () => {
    const db = await makeTestDb();
    const accountId = randomUUID();
    const cleared = await addMailbox(db, accountId, { inboundQuietSince: daysAgo(5), blockedAt: daysAgo(3) });
    const held = await addMailbox(db, accountId, { inboundQuietSince: daysAgo(4) });
    for (let a = 0; a < 3; a += 1) await addArrival(db, accountId, cleared.id, hoursAgo(3));
    for (let a = 0; a < 2; a += 1) await addArrival(db, accountId, held.id, hoursAgo(4));

    const result = await inboundQuietPass(db, NOW, { accountId });
    expect(result).toEqual({ tripped: 0, cleared: 1 });
    const c = await rowOf(db, cleared.id);
    expect(c.inboundQuietSince).toBeNull();
    const h = await rowOf(db, held.id);
    expect(h.inboundQuietSince.getTime()).toBe(daysAgo(4).getTime());
  });
});
