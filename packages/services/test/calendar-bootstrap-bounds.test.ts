import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeTestDb } from "@trafficflow/db/testing";
import { accounts, mailboxes, recordChange } from "@trafficflow/db";
import { calendarFeed, setCalendarSettings } from "@trafficflow/services/calendar";
import { SyncService, dbFor, type ServiceContext } from "../src/index.js";

/**
 * A calendar-only bootstrap used to read BOTH catch-up limits with two helpers over the same
 * floor: `prunedThroughSeq` for the page-cursor tag, then `highWaterSeq` — itself a `seqBounds`
 * call carrying the very same floor as a scalar subquery. On a log of thousands of rows the
 * calendar-only first delta paid for that floor twice. One `seqBounds` read answers both.
 *
 * ── WATCHED FAILING ─────────────────────────────────────────────────────────────────────────
 *
 * Restore the pair of reads in `sync-service.ts#getChanges` and every count below goes to two
 * statements mentioning `account_sync_state`, even on the empty first calendar delta.
 */

const svc = new SyncService();
const NOW = new Date("2026-09-16T00:00:00.000Z");

type Db = Awaited<ReturnType<typeof makeTestDb>>;
interface Doors { query: (...a: unknown[]) => Promise<unknown>; exec: (...a: unknown[]) => Promise<unknown> }

/** Forward every statement through, recording only the SQL text while counting is on. */
function sqlSpy(db: Db): { sql: () => string[]; on: () => void; off: () => void } {
  const client = (db as unknown as { $client: Doors }).$client;
  const seen: string[] = [];
  let counting = false;
  for (const door of ["query", "exec"] as const) {
    const inner = client[door].bind(client);
    client[door] = (...a: unknown[]): Promise<unknown> => {
      if (counting && typeof a[0] === "string") seen.push(a[0]);
      return inner(...(a as []));
    };
  }
  return { sql: () => seen, on: () => { counting = true; seen.length = 0; }, off: () => { counting = false; } };
}

/** Statements touching the account's sync-state row, the scalar subquery inside `seqBounds` included. */
function boundsReads(sql: string[]): number {
  return sql.filter((s) => s.includes("account_sync_state")).length;
}

async function world() {
  const db = await makeTestDb();
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `bounds-${accountId.slice(0, 8)}` });
  const [mb] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "a@x.example" }).returning();
  const ctx: ServiceContext = {
    db: dbFor(db, accountId), accountId, userId: null,
    now: () => NOW, requestId: "r",
  };
  return { db, accountId, mailboxId: mb!.id, ctx };
}

/** The counts in a fixed shuffled order, so a regression names the count it tripped on. */
function shuffled(counts: number[]): number[] {
  let s = 174;
  const rest = [...counts];
  for (let i = rest.length - 1; i > 0; i--) {
    s = (s * 16807) % 2147483647;
    const j = s % (i + 1);
    [rest[i], rest[j]] = [rest[j]!, rest[i]!];
  }
  return rest;
}

describe("the calendar-only bootstrap reads both limits together", () => {
  it("costs one bounds statement per first delta, however many mail-only rows the log holds", async () => {
    for (const count of shuffled([0, 1, 3, 7])) {
      const w = await world();
      const seqs: bigint[] = [];
      for (let i = 0; i < count; i++) {
        seqs.push(await w.db.transaction((tx) => recordChange(tx as never, {
          accountId: w.accountId, entityType: "message", entityId: randomUUID(), op: "create",
        })));
      }
      const spy = sqlSpy(w.db);
      // With the floor spelled out...
      spy.on();
      const stated = await svc.getChanges(w.ctx, { calendar: calendarFeed, calendarOnly: true, since: "0", limit: 100 });
      spy.off();
      expect(boundsReads(spy.sql()), `the ${count}-row first delta read the limits more than once`)
        .toBe(1);
      // ...and with it omitted — the same bootstrap, the same one read.
      spy.on();
      const omitted = await svc.getChanges(w.ctx, { calendar: calendarFeed, calendarOnly: true, limit: 100 });
      spy.off();
      expect(boundsReads(spy.sql()), `the ${count}-row first delta with no since read the limits more than once`)
        .toBe(1);
      for (const delta of [stated, omitted]) {
        expect(delta.changes).toEqual({ creates: [], updates: [], moves: [], deletes: [] });
        expect(delta.cursor).toBe(svc.encodeCursor(seqs[seqs.length - 1] ?? 0n, null));
        expect(delta.hasMore).toBe(false);
        expect(delta.serverTime).toBe(NOW.toISOString());
      }
    }
  });

  it("rides the settings row on the first delta and still takes both reads when resuming", async () => {
    const w = await world();
    const { seq: settingsSeq } = await setCalendarSettings(w.ctx, { enabled: true });
    expect(settingsSeq).not.toBeNull();
    const mailSeq = await w.db.transaction((tx) => recordChange(tx as never, {
      accountId: w.accountId, entityType: "message", entityId: randomUUID(), op: "create",
    }));
    const spy = sqlSpy(w.db);
    spy.on();
    const delta = await svc.getChanges(w.ctx, { calendar: calendarFeed, calendarOnly: true, since: "0", limit: 100 });
    spy.off();
    expect(Object.values(delta.changes).flat().map((change) => change.type)).toEqual(["settings"]);
    expect(Object.values(delta.changes).flat()[0]!.entity)
      .toEqual({ accountId: w.accountId, calendarEnabledAt: NOW.toISOString() });
    expect(delta.cursor).toBe(svc.encodeCursor(mailSeq, null));

    // Resuming from the settings seq: the mail row stays behind the calendar's types, so nothing
    // is served — and the bounds read and the final floor read both still happen.
    const resumedSpy = sqlSpy(w.db);
    resumedSpy.on();
    const resumed = await svc.getChanges(w.ctx, {
      calendar: calendarFeed, calendarOnly: true, since: svc.encodeCursor(settingsSeq!, null),
    });
    resumedSpy.off();
    expect(Object.values(resumed.changes).flat()).toEqual([]);
    expect(boundsReads(resumedSpy.sql()), "the resume lost the bounds or the final floor read").toBe(2);
  });
});