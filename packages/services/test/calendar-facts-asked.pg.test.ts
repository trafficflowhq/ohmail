/**
 * THE STATUS FACTS OF A CALENDAR CHANGE ARE READ ONLY FOR A REQUEST THAT ASKS. A feed page that does
 * not ask sends the statements it always sent and no new member; one that asks gets the retry clock
 * on each mark and the provider's settlement of the record, read in the marks' own statement: no
 * statement more. Real Postgres: the statements are counted at the account's own handle. Every value
 * is invented.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { accounts, calCalendars, calConnections, calEvents, calSettings, calWrites } from "@trafficflow/db";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { appliedPayloadOf, writePayloadOf } from "@trafficflow/db/calendar";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import type { CalendarEventAct, CalendarEventRecord } from "@ohmail/wire";
import { calendarFeed } from "@trafficflow/services/calendar";
import { dbFor } from "../src/context.js";
import { LAST_APPLIED_SHOWN_MS } from "../src/calendar/write-marks.js";
import { statementSeam } from "./helpers/statement-seam.js";

const PG_UP = await realPgAvailable();
let owned: OwnedDb;
let db: OwnedDb["db"];

interface World {
  readonly accountId: string;
  readonly calendarId: string;
  readonly eventId: string;
  readonly quietId: string;
}

const retitle = (eventId: string, base: string, title: string): CalendarEventAct =>
  ({ kind: "calendar_event_update", eventId, base, scope: { kind: "record" }, change: { title } });

/**
 * One account with two events. The first was changed twice: a change the provider took a moment ago, whose
 * settlement stamped the event, and one still owed after two tries. The second was last stamped two days ago.
 */
async function world(): Promise<World> {
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `cf-${accountId.slice(0, 8)}` });
  await db.insert(calSettings).values({ accountId, enabledAt: new Date() });
  const [conn] = await db.insert(calConnections).values({
    accountId, provider: "google", label: "", status: "active", nextPollAt: sql`clock_timestamp() + interval '1 hour'`,
  }).returning({ id: calConnections.id });
  const [cal] = await db.insert(calCalendars).values({
    accountId, connectionId: conn!.id, providerId: `cal-${accountId.slice(0, 6)}`, name: "Studio", access: "owner",
  }).returning({ id: calCalendars.id });
  const day = Date.UTC(2026, 10, 18, 9);
  const event = (providerId: string, updatedAt: Date) => ({
    accountId, calendarId: cal!.id, providerId, versionTag: '"v1"', uid: `uid-${providerId}`, title: "Kiln check",
    startKind: "date", startLocal: "20261118", endKind: "date", endLocal: "20261119",
    startsAt: new Date(day), endsAt: new Date(day + 3_600_000), portableCopy: true, updatedAt,
  });
  const settledAt = new Date(Date.now() - 60_000);
  const [fresh, quiet] = await db.insert(calEvents).values([
    event("evt-fresh", settledAt), event("evt-quiet", new Date(Date.now() - 2 * LAST_APPLIED_SHOWN_MS)),
  ]).returning({ id: calEvents.id, updatedAt: calEvents.updatedAt });
  const first = retitle(fresh!.id, fresh!.updatedAt.toISOString(), "Kiln check, early");
  const second = retitle(fresh!.id, fresh!.updatedAt.toISOString(), "Kiln check, late");
  await db.insert(calWrites).values([
    {
      accountId, calendarId: cal!.id, eventId: fresh!.id, op: "update", idempotencyKey: "taken", state: "applied", attempts: 1,
      payload: appliedPayloadOf(first), createdAt: new Date(settledAt.getTime() - 5_000), updatedAt: settledAt,
    },
    {
      accountId, calendarId: cal!.id, eventId: fresh!.id, op: "update", idempotencyKey: "owed", state: "pending", attempts: 2,
      nextAttemptAt: new Date(Date.now() + 60_000), payload: writePayloadOf(second, null), createdAt: new Date(settledAt.getTime() + 5_000),
    },
  ]);
  return { accountId, calendarId: cal!.id, eventId: fresh!.id, quietId: quiet!.id };
}

/** The account's handle, and every statement sent through it. */
function counted(accountId: string) {
  const sent: string[] = [];
  const handle = statementSeam(dbFor(db, accountId), (text) => {
    sent.push(text);
    return null;
  });
  return { handle, sent };
}

describe.skipIf(!PG_UP)("the status facts of a calendar change, asked for or not", () => {
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    owned = makeOwnedDb(PG_TEST_URL);
    db = owned.db;
  }, 120_000);
  afterAll(async () => {
    await owned?.close();
  });

  const build = async (w: World, ids: readonly string[], facts?: boolean) => {
    const { handle, sent } = counted(w.accountId);
    const built = await calendarFeed.build(handle, w.accountId, "calendar_event", ids, facts === undefined ? undefined : { facts });
    return { sent, records: ids.map((id) => built.get(id) as CalendarEventRecord) };
  };

  it("a page that does not ask reads nothing of them and sends no new member", async () => {
    const w = await world();
    const plain = await build(w, [w.eventId, w.quietId]);
    const asked = await build(w, [w.eventId, w.quietId], true);
    expect(plain.sent.filter((text) => /attempts|next_attempt_at|is_mark/.test(text))).toEqual([]);
    // Four statements, as before the facts existed (compared with that builder text for text when this was written).
    expect(plain.sent).toHaveLength(4);
    // The facts ride the marks' own statement: the asking page reads them there and sends no statement more.
    expect(asked.sent.length).toBe(plain.sent.length);
    expect(asked.sent.filter((text) => /next_attempt_at/.test(text))).toHaveLength(1);
    expect(asked.sent.filter((text) => !plain.sent.includes(text))).toHaveLength(1);
    const [record] = plain.records;
    expect(record).not.toHaveProperty("lastApplied");
    expect(record!.writes).toHaveLength(1);
    expect(record!.writes[0]).toMatchObject({ key: "owed", state: "pending" });
    expect(record!.writes[0]).not.toHaveProperty("attempts");
    expect(record!.writes[0]).not.toHaveProperty("nextAttemptAt");
    // Asked for nothing in so many words is not asked.
    expect((await build(w, [w.eventId, w.quietId], false)).sent).toEqual(plain.sent);
  });

  it("a page that asks carries the retry clock and the provider's settlement of that very copy", async () => {
    const w = await world();
    const { records: [record, quiet] } = await build(w, [w.eventId, w.quietId], true);
    expect(record!.writes.map((m) => m.key)).toEqual(["owed"]);
    expect(record!.writes[0]).toMatchObject({ key: "owed", state: "pending", attempts: 2, nextAttemptAt: expect.any(String) });
    expect(record!.lastApplied).toEqual({ key: "taken", at: record!.updatedAt });
    expect(quiet).not.toHaveProperty("lastApplied");
    expect(quiet!.writes).toEqual([]);
  });

  it("a settlement is the record's only while its stamp is the record's, and only inside the window it is shown", async () => {
    const w = await world();
    const settlement = async () => (await build(w, [w.eventId], true)).records[0]!.lastApplied;
    expect((await settlement())?.key).toBe("taken");
    // A later reading stamped the event again: the copy a device now holds is not the one that settlement left.
    await db.update(calEvents).set({ updatedAt: new Date() }).where(eq(calEvents.id, w.eventId));
    expect(await settlement()).toBeUndefined();
    // Stamps that agree again, but from before the window: not read, though they still agree.
    const old = new Date(Date.now() - 2 * LAST_APPLIED_SHOWN_MS);
    await db.update(calWrites).set({ updatedAt: old }).where(and(eq(calWrites.accountId, w.accountId), eq(calWrites.idempotencyKey, "taken")));
    await db.update(calEvents).set({ updatedAt: old }).where(eq(calEvents.id, w.eventId));
    expect(await settlement()).toBeUndefined();
    // And the marks are the same marks whether the facts are asked for or not.
    const strip = (record: CalendarEventRecord) => record.writes.map(({ attempts: _a, nextAttemptAt: _n, ...mark }) => mark);
    expect(strip((await build(w, [w.eventId], true)).records[0]!)).toEqual(strip((await build(w, [w.eventId])).records[0]!));
  });

  it("the first load's pages ask or do not ask as the request did", async () => {
    const w = await world();
    const page = async (facts?: boolean) => {
      const { handle, sent } = counted(w.accountId);
      const slice = await calendarFeed.snapshotPage(handle, w.accountId, {
        now: new Date(Date.UTC(2026, 10, 18, 12)), window: calendarFeed.window, span: null, after: null, limit: 50,
        ...(facts === undefined ? {} : { facts }),
      });
      return { sent, record: slice.events.find((e) => e.id === w.eventId)!.entity as CalendarEventRecord };
    };
    const plain = await page();
    const asked = await page(true);
    expect(asked.sent.length).toBe(plain.sent.length);
    expect(plain.sent.filter((text) => /attempts|next_attempt_at|is_mark/.test(text))).toEqual([]);
    expect(plain.record).not.toHaveProperty("lastApplied");
    expect(plain.record.writes[0]).not.toHaveProperty("attempts");
    expect(asked.record.lastApplied?.key).toBe("taken");
    expect(asked.record.writes[0]).toMatchObject({ attempts: 2 });
  });
});
