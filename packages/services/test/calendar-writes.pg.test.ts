import { writeMarksOf } from "../src/calendar/write-marks.js";
import { buildEvents } from "../src/calendar/feed.js";
import { BENCH_CALDAV_PLACE, BENCH_PROVEN_REPEATS } from "../../cal-providers/test/support/bench-proven-repeats.js";
import { DEFAULT_LIMITS, formatRRule, instant, intlZones, parseRRule, readCalendar, storedTimeOf } from "@ohmail/cal-core";
import { changedTeamsRequest } from "../../cal-core/test/corpus/changed-teams.js";
import { availabilityOf } from "../src/calendar/availability.js";
import { randomUUID } from "node:crypto";
import { bridgeTx, dbFor, withAccountTx } from "../src/context.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { accounts, calAlarms, calAttendees, calCalendars, calConnections, calEvents, calSettings, calWrites, changeLog, invitationCalendarId, mailboxes, messageInvitations } from "@trafficflow/db";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { appliedPayloadOf, CALENDAR_WRITE_LIMITS, limitCalendarRefusals, writePayloadOf } from "@trafficflow/db/calendar";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import type { CalendarEventAct, CalendarEventFields } from "@ohmail/wire";
import { endedRule, proofPlaceOf } from "@ohmail/cal-providers";
import {
  CALENDAR_BUILDERS, calendarFeed, checkedAct, cutToFit, dismissCalendarWrite, recordCalendarWrite as record, retryCalendarWrite,
} from "@trafficflow/services/calendar";
import { answerInvitation } from "../src/invitation-answer-service.js";
import { materializeMessage } from "../src/dto/materialize.js";
import { invitationLetter, mailboxAt, ME, ORGANIZER, outbox } from "./_invitation-answer.js";
import { ServiceError, type ServiceContext } from "../src/index.js";

/** A CalDAV account's server in these cases, taken as the one the bench's repeat proof was run at: its row is the bench's. */
const DAV_URL = "https://dav.example.test/";
const DAV_PROVEN = { [proofPlaceOf("caldav", DAV_URL)!]: BENCH_PROVEN_REPEATS[BENCH_CALDAV_PLACE] };
/** The door as the routes call it, but for the repeats it takes as proven: the bench's row at the CalDAV server of these cases. */
const recordCalendarWrite = (c: ServiceContext, key: string, body: unknown) => record(c, key, body, { proven: DAV_PROVEN });

/**
 * THE CALENDAR'S WRITE DOOR, on a real Postgres: an act recorded once under its key, on the copy it
 * was made on, for what the account may write, within its bounds; the event's record carrying what
 * waits; and the two words a person has for a refused write. Nothing here reaches a provider: the
 * door records, the worker's drain writes. Every value is invented.
 */
const PG_UP = await realPgAvailable();
let owned: OwnedDb;
let db: OwnedDb["db"];

const ctx = (accountId: string): ServiceContext => ({
  db: dbFor(db, accountId), accountId, userId: null, now: () => new Date(), requestId: `cw-${randomUUID().slice(0, 8)}`,
});

const FIELDS: CalendarEventFields = {
  title: "Glaze firing", start: { kind: "zoned", value: "20261117T090000", zone: "Europe/Zurich" },
  end: { kind: "zoned", value: "20261117T100000", zone: "Europe/Zurich" }, notes: null, place: "Studio 2", callLink: null,
  busy: true, private: false, repeat: null, invitees: [], alarms: [15],
};

interface World {
  readonly accountId: string;
  readonly connectionId: string;
  readonly calendarId: string;
  readonly eventId: string;
  readonly updatedAt: string;
}

/** An account with its calendar on, one Google connection, one calendar it owns, and one event the provider holds. */
async function world(o: { provider?: string; access?: string; status?: string; organizer?: string | null; myAnswer?: string | null } = {}): Promise<World> {
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `cw-${accountId.slice(0, 8)}` });
  await db.insert(calSettings).values({ accountId, enabledAt: new Date() });
  await db.insert(mailboxes).values({ accountId, provider: "imap", address: `mila-${accountId.slice(0, 6)}@example.test`, status: "connected" });
  const [conn] = await db.insert(calConnections).values({
    accountId, provider: o.provider ?? "google", label: "", status: o.status ?? "active", nextPollAt: sql`clock_timestamp() + interval '1 hour'`,
    serverUrl: o.provider === "caldav" ? DAV_URL : null,
  }).returning({ id: calConnections.id });
  const [cal] = await db.insert(calCalendars).values({
    accountId, connectionId: conn!.id, providerId: `cal-${accountId.slice(0, 6)}`, name: "Studio", access: o.access ?? "owner",
  }).returning({ id: calCalendars.id });
  const [ev] = await db.insert(calEvents).values({
    accountId, calendarId: cal!.id, providerId: "evt-1", versionTag: '"v1"', uid: "uid-1", title: "Kiln check",
    startKind: "instant", startLocal: "20261118T090000Z", endKind: "instant", endLocal: "20261118T100000Z",
    startsAt: new Date("2026-11-18T09:00:00Z"), endsAt: new Date("2026-11-18T10:00:00Z"),
    portableCopy: true, organizer: o.organizer ?? null, myAnswer: o.myAnswer ?? null,
  }).returning({ id: calEvents.id, updatedAt: calEvents.updatedAt });
  return { accountId, connectionId: conn!.id, calendarId: cal!.id, eventId: ev!.id, updatedAt: ev!.updatedAt.toISOString() };
}

const create = (w: World, over: Partial<CalendarEventFields> = {}, eventId: string = randomUUID()): CalendarEventAct =>
  ({ kind: "calendar_event_create", eventId, calendarId: w.calendarId, event: { ...FIELDS, ...over } });
const update = (w: World, change: Partial<CalendarEventFields>, base = w.updatedAt, after?: string): CalendarEventAct =>
  ({ kind: "calendar_event_update", eventId: w.eventId, base, ...(after === undefined ? {} : { after }), scope: { kind: "record" }, change });

async function changedInvitation(w: World, providerId = "changed", version = '"v2"') {
  await db.update(calConnections).set({ principal: ME }).where(eq(calConnections.id, w.connectionId));
  await db.update(calEvents).set({ repeatRule: "FREQ=DAILY;COUNT=3" }).where(eq(calEvents.id, w.eventId));
  const at = String(Date.UTC(2026, 10, 20, 9));
  const [day] = await db.insert(calEvents).values({
    accountId: w.accountId, calendarId: w.calendarId, providerId, versionTag: version, uid: "uid-1",
    recurrenceId: at, occurrenceAt: new Date(Number(at)), title: "Moved lesson", organizer: ORGANIZER, myAnswer: "none",
    startKind: "instant", startLocal: "20261120T110000Z", endKind: "instant", endLocal: "20261120T120000Z",
    startsAt: new Date("2026-11-20T11:00:00Z"), endsAt: new Date("2026-11-20T12:00:00Z"),
  }).returning({ id: calEvents.id, updatedAt: calEvents.updatedAt });
  await db.insert(calAttendees).values([w.eventId, day!.id].map((eventId) => ({
    accountId: w.accountId, eventId, address: ME, role: "required", answer: "none",
  })));
  return { at, day: day!, master: (await db.select({ updatedAt: calEvents.updatedAt }).from(calEvents).where(eq(calEvents.id, w.eventId)))[0]! };
}

const weeklyOriginal = (start: string, end: string, rule: string, changed: readonly string[] = []) => [
  "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//EN",
  "BEGIN:VEVENT", "UID:weekly@example.test", "DTSTAMP:20261101T000000Z",
  `DTSTART;TZID=Europe/Zurich:${start}`, `DTEND;TZID=Europe/Zurich:${end}`, `RRULE:${rule}`,
  "END:VEVENT", ...changed, "END:VCALENDAR", "",
].join("\r\n");

const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "accepted";
  } catch (err) {
    return err instanceof ServiceError ? `${err.httpStatus} ${err.code}` : `threw ${String(err)}`;
  }
};

const rowsOf = (accountId: string) => db.select({
  id: calWrites.id, key: calWrites.idempotencyKey, op: calWrites.op, state: calWrites.state, refusal: calWrites.refusal,
  base: calWrites.baseVersionTag, eventId: calWrites.eventId, payload: calWrites.payload,
}).from(calWrites).where(eq(calWrites.accountId, accountId)).orderBy(asc(calWrites.createdAt), asc(calWrites.idempotencyKey));

const eventRows = (accountId: string) => db.select({ id: calEvents.id, providerId: calEvents.providerId, uid: calEvents.uid, title: calEvents.title, versionTag: calEvents.versionTag })
  .from(calEvents).where(eq(calEvents.accountId, accountId)).orderBy(asc(calEvents.title));

const pollOf = async (w: World) => (await db.select({ at: calConnections.nextPollAt }).from(calConnections).where(eq(calConnections.id, w.connectionId)))[0]!.at!;

describe.skipIf(!PG_UP)("the calendar's write door", () => {
  const floatingTimes = {
    start: { kind: "floating", value: ["20261118", "093000"].join("T") },
    end: { kind: "floating", value: ["20261118", "103000"].join("T") },
  } as const;
  it.each(["google", "microsoft"])(
    "refuses floating times on %s before recording a create or edit",
    async (provider) => {
      const w = await world({ provider });
      for (const act of [update(w, floatingTimes), create(w, floatingTimes)]) {
        await expect(record(ctx(w.accountId), randomUUID(), act, { fixes: true })).rejects.toMatchObject({
          details: { reason: "field_unwritable" },
        });
        expect(await rowsOf(w.accountId)).toEqual([]);
      }
      await db
        .update(calEvents)
        .set({
          startKind: "floating",
          startLocal: floatingTimes.start.value,
          endKind: "floating",
          endLocal: floatingTimes.end.value,
        })
        .where(eq(calEvents.id, w.eventId));
      const title = await record(ctx(w.accountId), "title-only", update(w, { title: "Updated" }), {
        fixes: true,
      });
      expect(title.answer.write?.state).toBe("pending");
    },
  );
  it.each([
    ["caldav", true],
    ["google", false],
  ] as const)("keeps accepting floating times on %s with fixes %s", async (provider, fixes) => {
    const w = await world({ provider });
    for (const act of [update(w, floatingTimes), create(w, floatingTimes)]) {
      const result = await record(ctx(w.accountId), randomUUID(), act, { fixes });
      expect(result.answer.write?.state).toBe("pending");
    }
  });
  it("sends the retry clock with a mark and confirms only a recent provider settlement", async () => {
    const w = await world(),
      c = ctx(w.accountId);
    const act = update(w, { title: "Later" });
    const at = new Date();
    await recordCalendarWrite(c, "first", act);
    // The facts are read for a request that asks for them (`calendar-facts-asked.pg.test.ts` holds the unasked page).
    const get = async () =>
      (await buildEvents(c.db, w.accountId, [w.eventId], undefined, { facts: true })).get(w.eventId)!;
    await db
      .update(calWrites)
      .set({ attempts: 2, nextAttemptAt: at })
      .where(eq(calWrites.accountId, w.accountId));
    expect((await get()).writes[0]).toMatchObject({ attempts: 2, nextAttemptAt: at.toISOString() });
    await db
      .update(calWrites)
      .set({ state: "applied", payload: appliedPayloadOf(act), updatedAt: at })
      .where(eq(calWrites.accountId, w.accountId));
    await db.update(calEvents).set({ updatedAt: at }).where(eq(calEvents.id, w.eventId));
    expect((await get()).lastApplied).toEqual({ key: "first", at: at.toISOString() });
    await db
      .insert(calWrites)
      .values({
        accountId: w.accountId,
        calendarId: w.calendarId,
        eventId: randomUUID(),
        op: "create",
        idempotencyKey: "first:2",
        payload: {},
        state: "pending",
      });
    expect((await get()).lastApplied).toBeUndefined();
    await db
      .update(calWrites)
      .set({ state: "refused" })
      .where(and(eq(calWrites.accountId, w.accountId), eq(calWrites.idempotencyKey, "first:2")));
    expect((await get()).lastApplied).toBeUndefined();
    await db
      .delete(calWrites)
      .where(and(eq(calWrites.accountId, w.accountId), eq(calWrites.idempotencyKey, "first:2")));
    for (const payload of [
      { supersededEdit: "expired" },
      { replySuperseded: true },
      { dismissedReply: true },
      { act: { localOnly: true } },
    ]) {
      await db.update(calWrites).set({ payload }).where(eq(calWrites.accountId, w.accountId));
      expect((await get()).lastApplied).toBeUndefined();
    }
    const old = new Date(at.getTime() - 25 * 3600000);
    await db
      .update(calWrites)
      .set({ payload: appliedPayloadOf(act), updatedAt: old })
      .where(eq(calWrites.accountId, w.accountId));
    expect((await get()).lastApplied).toBeUndefined();
    await db.update(calEvents).set({ updatedAt: old }).where(eq(calEvents.id, w.eventId));
    expect((await get()).lastApplied).toBeUndefined();
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan=off`);
      return tx.execute(sql`explain select w.idempotency_key from cal_writes w join cal_events e on e.account_id=w.account_id and e.id=w.event_id and w.updated_at=e.updated_at
          where w.account_id=${w.accountId} and w.event_id=${w.eventId} and w.state='applied' and w.updated_at>=now()-interval '24 hours'`);
    });
    expect(JSON.stringify(plan)).toContain("cal_writes_idempotency_uq");
  });
  it.each(["google", "microsoft", "caldav"])("explains a recurring meeting refusal before recording a write on %s", async provider => {
    const w = await world({ provider });
    const made = create(w, { repeat: "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;COUNT=4" });
    await expect(record(ctx(w.accountId), "custom-repeat", made)).rejects.toMatchObject({ details: { reason: "repeat_unsupported" } });
    expect(await rowsOf(w.accountId)).toEqual([]);
  });

  it.each(["google", "microsoft", "caldav"])("advertises and records a selected repeat on %s", async provider => {
    const w = await world({ provider });
    const held = await CALENDAR_BUILDERS.calendar_connection(ctx(w.accountId).db, w.accountId, [w.connectionId]);
    expect.soft(held.get(w.connectionId)?.repeatShapes).toContain("weeks_on_days/count");
    const made = { ...create(w, { repeat: "FREQ=WEEKLY;INTERVAL=3;BYDAY=TU,TH;COUNT=5" }), repeatSelected: true };
    await expect(record(ctx(w.accountId), "selected-repeat", made)).resolves.toMatchObject({ answer: { write: { state: "pending" } } });
  });

  it.each(["google", "microsoft", "caldav"])("refuses an unsupported editor repeat before recording anything on %s", async provider => {
    const w = await world({ provider });
    const made = { ...create(w, { repeat: "FREQ=HOURLY;COUNT=5" }), repeatSelected: true };
    await expect(record(ctx(w.accountId), "hourly", made)).rejects.toMatchObject({ details: { reason: "repeat_unsupported" } });
    expect(await rowsOf(w.accountId)).toEqual([]);
  });

  it("rejects a new repeat with a last day that the provider might keep and the calendar omits", async () => {
    const w = await world({ provider: "caldav" });
    const c = { ...ctx(w.accountId), now: () => new Date(Date.UTC(2027, 2, 22)) };
    const rule = parseRRule("FREQ=DAILY")!;
    const until = (minute: number) => formatRRule({ ...rule, until: instant(Date.UTC(2027, 2, 28, 0, minute)) });
    const make = (minute: number) => ({
      ...create(w, {
        start: { kind: "zoned", value: "20270322" + "T" + "023000", zone: "Europe/Zurich" },
        end: { kind: "zoned", value: "20270322" + "T" + "033000", zone: "Europe/Zurich" },
        repeat: until(minute),
      }),
      repeatSelected: true,
    });
    await expect(record(c, "ambiguous-end", make(30))).rejects.toMatchObject({ details: { reason: "repeat_unsupported" } });
    expect(await rowsOf(w.accountId)).toEqual([]);
    await expect(record(c, "unambiguous-end", make(29))).resolves.toMatchObject({ answer: { write: { state: "pending" } } });
  });

  it("refuses an unrepresentable repeat before recording any write", async () => {
    const w = await world({ provider: "microsoft" });
    const made = create(w, { start: { kind: "date", value: "20270331" }, end: { kind: "date", value: "20270401" },
      repeat: "FREQ=MONTHLY;BYMONTHDAY=31" });
    await expect(record(ctx(w.accountId), "monthly-31", { ...made, repeatSelected: true })).rejects.toMatchObject({ details: { reason: "repeat_unsupported" } });
    expect(await rowsOf(w.accountId)).toEqual([]);
  });

  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    owned = makeOwnedDb(PG_TEST_URL);
    db = owned.db;
  }, 120_000);
  afterAll(async () => { await owned?.close(); });

  it("records one act once under its key: the press twice is one row, one event and one answer; another act under the key is refused", async () => {
    const w = await world();
    const act = create(w);
    const first = await recordCalendarWrite(ctx(w.accountId), "press-1", act);
    const again = await recordCalendarWrite(ctx(w.accountId), "press-1", act);
    expect(first.answer.write).toEqual({ id: expect.any(String), key: "press-1", state: "pending", reason: null });
    expect(again.answer.write).toEqual(first.answer.write);
    expect([first.seq === null, again.seq]).toEqual([false, null]);
    expect((await rowsOf(w.accountId)).length).toBe(1);
    expect((await eventRows(w.accountId)).filter((e) => e.title === "Glaze firing").length).toBe(1);
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "press-1", create(w, { title: "Another" }, (act as { eventId: string }).eventId))))
      .toBe("409 idempotency_replay");
    expect((await rowsOf(w.accountId)).length).toBe(1);
  });

  it("rejects reusing a completed calendar write key when its original act cannot be verified", async () => {
    const w = await world();
    const act = update(w, { title: "Kiln check, moved" });
    const first = (await recordCalendarWrite(ctx(w.accountId), "completed", act)).answer.write!;
    await db.update(calWrites).set({ state: "applied", payload: {} }).where(eq(calWrites.id, first.id));
    for (const body of [act, update(w, { title: "Another change" }), { ...act, eventId: randomUUID() }]) {
      expect(await refusal(recordCalendarWrite(ctx(w.accountId), "completed", body))).toBe("409 idempotency_replay");
    }
    expect((await rowsOf(w.accountId)).map(({ id }) => id)).toEqual([first.id]);
  });

  it("replays only the matching act after a calendar write settles", async () => {
    const w = await world();
    const act = update(w, { title: "Kiln check, moved" });
    const first = (await recordCalendarWrite(ctx(w.accountId), "completed", act)).answer.write!;
    await db.update(calWrites).set({ state: "applied", payload: appliedPayloadOf(checkedAct(act)) }).where(eq(calWrites.id, first.id));
    const replay = await recordCalendarWrite(ctx(w.accountId), "completed", act);
    expect(replay.answer.write).toEqual({ ...first, state: "applied" });
    for (const body of [update(w, { title: "Another change" }), { ...act, eventId: randomUUID() }]) {
      expect(await refusal(recordCalendarWrite(ctx(w.accountId), "completed", body))).toBe("409 idempotency_replay");
    }
    expect((await rowsOf(w.accountId)).map(({ id }) => id)).toEqual([first.id]);
  });

  it("makes one row of two arrivals at once under one key", async () => {
    const w = await world();
    const act = update(w, { title: "Kiln check, moved" });
    const both = await Promise.all([1, 2, 3].map(() => recordCalendarWrite(ctx(w.accountId), "press-at-once", act)));
    expect(new Set(both.map((b) => b.answer.write!.id)).size).toBe(1);
    expect((await rowsOf(w.accountId)).map((r) => r.state)).toEqual(["pending"]);
  });

  it("records presses on several events of one connection at once, each its own row: none waits on another's hold of the connection", async () => {
    const w = await world();
    const others = await Promise.all(Array.from({ length: 5 }, async (_, i) => (await db.insert(calEvents).values({
      accountId: w.accountId, calendarId: w.calendarId, providerId: `evt-${i + 2}`, versionTag: '"v1"', uid: `uid-${i + 2}`, title: "Kiln check",
      startKind: "instant", startLocal: "20261118T090000Z", endKind: "instant", endLocal: "20261118T100000Z",
      startsAt: new Date("2026-11-18T09:00:00Z"), endsAt: new Date("2026-11-18T10:00:00Z"),
    }).returning({ id: calEvents.id, updatedAt: calEvents.updatedAt }))[0]!));
    const events = [{ id: w.eventId, base: w.updatedAt }, ...others.map((e) => ({ id: e.id, base: e.updatedAt.toISOString() }))];
    for (let round = 0; round < 3; round++) {
      const all = await Promise.allSettled(events.map((e, i) => recordCalendarWrite(ctx(w.accountId), `at-once-${round}-${i}`, {
        kind: "calendar_event_update", eventId: e.id, base: e.base, scope: { kind: "record" }, change: { title: `Round ${round}` },
      })));
      expect(all.map((r) => (r.status === "fulfilled" ? r.value.answer.write!.state : String(r.reason)))).toEqual(Array(events.length).fill("pending"));
      await db.delete(calWrites).where(eq(calWrites.accountId, w.accountId));
    }
  });

  it("stands a new event in the store as wanted, named by its write, with its invitees and reminders, and wakes its connection", async () => {
    const w = await world();
    const act = create(w, { invitees: [{ address: "Giulia@Example.TEST", name: " Giulia ", role: "optional" }] });
    const before = await pollOf(w);
    const { answer } = await recordCalendarWrite(ctx(w.accountId), "press-new", act);
    const id = answer.write!.id;
    const event = (await eventRows(w.accountId)).find((e) => e.title === "Glaze firing")!;
    expect(event).toEqual({ id: (act as { eventId: string }).eventId, providerId: `pending:${id}`, uid: `pending:${id}`, title: "Glaze firing", versionTag: null });
    expect(await db.select({ address: calAttendees.address, name: calAttendees.name, role: calAttendees.role }).from(calAttendees).where(eq(calAttendees.eventId, event.id)))
      .toEqual([{ address: "giulia@example.test", name: "Giulia", role: "optional" }]);
    expect((await db.select({ m: calAlarms.minutesBefore }).from(calAlarms).where(eq(calAlarms.eventId, event.id))).map((a) => a.m)).toEqual([15]);
    expect(answer.events.map((e) => [e.id, e.title, e.writes.map((m) => [m.id, m.state, m.act?.kind])])).toEqual([
      [event.id, "Glaze firing", [[id, "pending", "calendar_event_create"]]],
    ]);
    expect((await pollOf(w)).getTime()).toBeLessThan(before.getTime());
  });

  it("wakes the connection again on a replay of a press still owed: a wake lost after the first commit is not left to the next turn", async () => {
    const w = await world();
    const act = create(w);
    await recordCalendarWrite(ctx(w.accountId), "press-replayed", act);
    // The first press committed, and its wake never ran: the connection is due an hour from now again.
    const later = new Date(Date.now() + 3_600_000);
    await db.update(calConnections).set({ nextPollAt: later }).where(eq(calConnections.id, w.connectionId));
    const { answer } = await recordCalendarWrite(ctx(w.accountId), "press-replayed", act);
    expect(answer.write).toMatchObject({ state: "pending" });
    expect((await rowsOf(w.accountId)).length).toBe(1);
    expect((await pollOf(w)).getTime()).toBeLessThan(later.getTime());
    // A replay of a write that is no longer owed wakes nothing.
    await db.update(calWrites).set({ state: "applied" }).where(eq(calWrites.accountId, w.accountId));
    await db.update(calConnections).set({ nextPollAt: later }).where(eq(calConnections.id, w.connectionId));
    await recordCalendarWrite(ctx(w.accountId), "press-replayed", act);
    expect((await pollOf(w)).getTime()).toBe(later.getTime());
  });

  it("leaves a connection that waits on a provider's word where it is: a press never pulls it inside the provider's wish", async () => {
    const w = await world();
    await db.update(calConnections).set({ errorCode: "throttled" }).where(eq(calConnections.id, w.connectionId));
    const before = await pollOf(w);
    const { answer } = await recordCalendarWrite(ctx(w.accountId), "press-waits", update(w, { title: "Later" }));
    expect(answer.write).toMatchObject({ state: "pending" });
    expect((await pollOf(w)).getTime()).toBe(before.getTime());
  });

  it("records a change made on an older copy as refused, version_stale, and wakes nothing", async () => {
    const w = await world();
    const before = await pollOf(w);
    const stale = new Date(Date.parse(w.updatedAt) - 60_000).toISOString();
    const { answer } = await recordCalendarWrite(ctx(w.accountId), "press-stale", update(w, { title: "Mine" }, stale));
    expect(answer.write).toMatchObject({ state: "refused", reason: "version_stale" });
    expect(answer.events[0]!.title).toBe("Kiln check");
    expect(answer.events[0]!.writes.map((m) => [m.state, m.reason, m.act?.kind])).toEqual([["refused", "version_stale", "calendar_event_update"]]);
    expect((await pollOf(w)).getTime()).toBe(before.getTime());
  });

  it("bounds an older device's chain of refusals and preserves the original receipt", async () => {
    const w = await world();
    const c = ctx(w.accountId);
    const stale = new Date(Date.parse(w.updatedAt) - 60_000).toISOString();
    const first = update(w, { title: "First" }, stale);
    const initial = await recordCalendarWrite(c, "old", first);
    let latest = initial.answer;
    for (let i = 0; i < 34; i++) {
      latest = (await recordCalendarWrite(c, `later-${i}`, update(w, { title: "Later" }, stale, latest.write!.key))).answer;
      expect(latest.write?.reason).toBe("earlier_refused");
    }
    const marks = latest.events[0]!.writes;
    expect(marks).toHaveLength(32);
    expect(marks[0]).toMatchObject({ key: "later-2", state: "refused", reason: "earlier_refused" });
    expect(marks.at(-1)?.key).toBe("later-33");
    expect((await rowsOf(w.accountId)).filter(r => r.state === "refused")).toHaveLength(32);
    expect((await recordCalendarWrite(c, "old", first)).answer.write).toEqual(initial.answer.write);
    expect(await refusal(retryCalendarWrite(c, marks[0]!.id))).toBe("409 calendar_write_left");
    const dismissed = await dismissCalendarWrite(c, marks[0]!.id);
    expect(dismissed.answer.events[0]!.writes).toEqual([]);
    expect((await recordCalendarWrite(c, "fresh", update(w, { place: "Garden" }))).answer.write?.state).toBe("pending");
  });

  it("dismisses the oldest account refusal with an expired mark when another event fills history", async () => {
    const w = await world();
    const c = ctx(w.accountId);
    const other = randomUUID();
    const old = update({ ...w, eventId: other }, { title: "Oldest" });
    await db.insert(calWrites).values(Array.from({ length: 800 }, (_, i) => {
      const eventId = i ? randomUUID() : other;
      return {
        accountId: w.accountId, calendarId: w.calendarId, eventId, op: "update", state: "refused", refusal: "content_refused",
        idempotencyKey: `history-${i}`, createdAt: new Date(Date.now() - 5000 + i),
        payload: writePayloadOf(i ? update({ ...w, eventId }, { title: "Later" }) : old, null, null),
      };
    }));
    // A pending creation reserves room for recovery without dismissing an unrelated refusal.
    await recordCalendarWrite(c, "creation", create(w));
    expect((await rowsOf(w.accountId)).filter(r => r.state === "refused")).toHaveLength(800);
    const stale = new Date(Date.parse(w.updatedAt) - 60_000).toISOString();
    await recordCalendarWrite(c, "new", update(w, { title: "New" }, stale));
    const rows = await rowsOf(w.accountId);
    expect(rows.filter(r => r.state === "refused")).toHaveLength(800);
    const marks = async () => (await writeMarksOf(c.db, w.accountId, [other])).get(other);
    expect(await marks()).toEqual([expect.objectContaining({ key: "history-0", state: "refused", reason: "expired", act: null })]);
    const id = rows.find(r => r.key === "history-0")!.id;
    expect(await refusal(retryCalendarWrite(c, id))).toBe("409 calendar_write_left");
    await dismissCalendarWrite(c, id);
    expect(await marks()).toBeUndefined();
  });

  it("holds the history limit when two transactions refuse writes at once", async () => {
    const w = await world();
    const row = (i: number) => ({
      accountId: w.accountId, calendarId: w.calendarId, eventId: w.eventId, op: "update",
      state: "refused", refusal: "content_refused", idempotencyKey: `history-${i}`,
      payload: writePayloadOf(update(w, { title: "Old" }), null, null),
    });
    await db.insert(calWrites).values(Array.from({ length: 31 }, (_, i) => row(i)));
    let arrived = 0;
    let release!: () => void;
    const together = new Promise<void>(resolve => { release = resolve; });
    await Promise.all([31, 32].map(i => withAccountTx(ctx(w.accountId), async handle => {
      const tx = bridgeTx(handle);
      await tx.insert(calWrites).values(row(i));
      if (++arrived === 2) release();
      await together;
      await limitCalendarRefusals(tx, w.accountId, []);
    })));
    expect((await rowsOf(w.accountId)).filter(r => r.state === "refused")).toHaveLength(32);
  });

  it("bounds marks from an older worker while preserving every pending edit", async () => {
    const w = await world();
    await db.insert(calWrites).values(Array.from({ length: 40 }, (_, i) => ({
      accountId: w.accountId, calendarId: w.calendarId, eventId: w.eventId, op: "update", state: "refused", refusal: "version_stale",
      idempotencyKey: `old-${i}`, createdAt: new Date(Date.now() - 5000 + i),
      payload: writePayloadOf(update(w, { title: "Old" }), null, null),
    })));
    const legacy = (await writeMarksOf(ctx(w.accountId).db, w.accountId, [w.eventId])).get(w.eventId)!;
    expect(legacy).toHaveLength(32);
    expect(legacy[0]?.key).toBe("old-8");
    const answer = (await recordCalendarWrite(ctx(w.accountId), "pending", update(w, { place: "Garden" }))).answer;
    const marks = answer.events[0]!.writes;
    expect(marks.filter(m => m.state === "refused")).toHaveLength(32);
    expect(marks[0]?.key).toBe("old-8");
    expect(marks.at(-1)).toMatchObject({ state: "pending", key: "pending" });
  });

  it.each(["event", "account"])("excludes every replaced edit from the %s limit", async (scope) => {
    const w = await world();
    const c = ctx(w.accountId);
    await recordCalendarWrite(c, "first", update(w, { title: "First" }));
    await recordCalendarWrite(c, "second", update(w, { title: "Second" }, w.updatedAt, "first"));
    await db.update(calWrites).set({ state: "refused", refusal: "field_unwritable" }).where(eq(calWrites.accountId, w.accountId));
    await db.update(calWrites).set({ refusal: "earlier_refused" }).where(and(eq(calWrites.accountId, w.accountId), eq(calWrites.idempotencyKey, "second")));

    // With a backlog one over the limit, replacing two rows with one fits exactly.
    const limit = scope === "event" ? CALENDAR_WRITE_LIMITS.openPerEvent : CALENDAR_WRITE_LIMITS.openPerAccount;
    await db.insert(calWrites).values(Array.from({ length: limit - 1 }, (_, i) => ({
      accountId: w.accountId, calendarId: w.calendarId, eventId: scope === "event" ? w.eventId : null,
      op: "update", state: "pending", idempotencyKey: `waiting-${i}`, payload: {},
    })));

    const fresh = await recordCalendarWrite(c, "latest", update(w, { title: "Latest" }, w.updatedAt, "second"));
    expect(fresh.answer.write?.state).toBe("pending");
    expect((await rowsOf(w.accountId)).filter(row => row.state !== "applied")).toHaveLength(limit);
    expect(await refusal(recordCalendarWrite(c, "extra", update(w, { place: "Hall" })))).toBe("409 calendar_writes_full");
  });

  it("keeps a refused title visible when the same session saves only new hours", async () => {
    const w = await world();
    const c = ctx(w.accountId);
    const title = update(w, { title: "Afternoon" });
    const first = await recordCalendarWrite(c, "title", title);
    const id = first.answer.write!.id;
    await db.update(calWrites).set({ state: "refused", refusal: "field_unwritable", attempts: 1 }).where(eq(calWrites.id, id));

    const hours = update(w, { start: FIELDS.start, end: FIELDS.end }, w.updatedAt, "title");
    const saved = await recordCalendarWrite(c, "hours", hours);
    expect(saved.answer.write).toMatchObject({ state: "pending", reason: null });
    expect(saved.answer.events[0]!.writes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id, state: "refused", reason: "field_unwritable", act: title }),
    ]));
    expect((await rowsOf(w.accountId)).find(row => row.key === "hours")!.payload).toMatchObject({ after: null, act: hours });
    await dismissCalendarWrite(c, id);
    expect((await rowsOf(w.accountId)).map(row => row.key)).toEqual(["hours"]);
  });

  it.each([true, false])("keeps uncovered fields at the head of a refused chain with a session predecessor: %s", async (linked) => {
    const w = await world();
    const c = ctx(w.accountId);
    const first = await recordCalendarWrite(c, "title", update(w, { title: "Afternoon" }));
    const second = await recordCalendarWrite(c, "place", update(w, { place: "Hall" }, w.updatedAt, "title"));
    await db.update(calWrites).set({ state: "refused", refusal: "field_unwritable", attempts: 1 }).where(eq(calWrites.id, first.answer.write!.id));
    await db.update(calWrites).set({ state: "refused", refusal: "earlier_refused" }).where(eq(calWrites.id, second.answer.write!.id));

    const fresh = await recordCalendarWrite(c, "new-place", update(w, { place: "Gallery" }, w.updatedAt, linked ? "place" : undefined));
    expect(fresh.answer.write?.state).toBe("pending");
    expect(fresh.answer.events[0]!.writes.map(mark => mark.key).sort()).toEqual(["new-place", "title"]);
    expect((await retryCalendarWrite(c, first.answer.write!.id)).answer.write?.state).toBe("pending");
  });

  it("keeps rapid edits retryable while the provider is still processing this event", async () => {
    const w = await world();
    const c = ctx(w.accountId);
    let previous: string | undefined;
    for (let i = 0; i < CALENDAR_WRITE_LIMITS.openPerEvent; i++) {
      const key = `queued-${i}`;
      await recordCalendarWrite(c, key, update(w, { title: key }, w.updatedAt, previous));
      previous = key;
    }
    const last = update(w, { title: "Latest" }, w.updatedAt, previous);
    await expect(recordCalendarWrite(c, "last", last)).rejects.toMatchObject({ retryable: true });
    await db.update(calWrites).set({ state: "applied" }).where(eq(calWrites.accountId, w.accountId));
    expect((await recordCalendarWrite(c, "last", last)).answer.write?.state).toBe("pending");
  });

  it("saves Saturday afternoon after a refused all-day edit without filling the queue", async () => {
    const w = await world();
    const c = ctx(w.accountId);
    await db.update(calEvents).set({
      startKind: "date", startLocal: "20261121", endKind: "date", endLocal: "20261122",
      startsAt: new Date(Date.UTC(2026, 10, 21)), endsAt: new Date(Date.UTC(2026, 10, 22)),
    }).where(eq(calEvents.id, w.eventId));
    const time = (hour: number) => ({ kind: "zoned" as const, value: ["20261121", hour + "0000"].join("T"), zone: "Europe/Zurich" });
    const hours = { start: time(12), end: time(18) };
    const first = update(w, hours);
    let result = await recordCalendarWrite(c, "first", first);
    let previous = "first";
    for (let i = 0; i <= CALENDAR_WRITE_LIMITS.openPerEvent; i++) {
      await db.update(calWrites).set({ state: "refused", refusal: "content_refused", attempts: 1 })
        .where(eq(calWrites.id, result.answer.write!.id));
      const key = `save-${i}`;
      result = await recordCalendarWrite(c, key, update(w, { ...hours, title: "Afternoon" }, w.updatedAt, previous));
      expect(result.answer.write).toMatchObject({ state: "pending", reason: null });
      expect(result.answer.events[0]!.writes.map(m => m.key)).toEqual([key]);
      previous = key;
    }
    expect((await recordCalendarWrite(c, "first", first)).answer.write)
      .toMatchObject({ state: "refused", reason: "content_refused" });
    expect(await refusal(recordCalendarWrite(c, "first", update(w, { title: "Different" })))).toBe("409 idempotency_replay");
  });

  it("recovers a full chain of refused edits on the current copy after reopening the calendar", async () => {
    const w = await world();
    const c = ctx(w.accountId);
    let previous: string | undefined;
    for (let i = 0; i < CALENDAR_WRITE_LIMITS.openPerEvent; i++) {
      const key = `old-${i}`;
      await recordCalendarWrite(c, key, update(w, { title: "Old" }, w.updatedAt, previous));
      previous = key;
    }
    const rows = await rowsOf(w.accountId);
    await db.update(calWrites).set({ state: "refused", refusal: "earlier_refused" }).where(eq(calWrites.eventId, w.eventId));
    await db.update(calWrites).set({ refusal: "content_refused", attempts: 1 }).where(eq(calWrites.id, rows[0]!.id));
    const fresh = await recordCalendarWrite(c, "fresh", update(w, { title: "New" }));
    expect(fresh.answer.events[0]!.writes.map(m => m.key)).toEqual(["fresh"]);
    expect(fresh.answer.write?.state).toBe("pending");
    expect(await refusal(retryCalendarWrite(c, rows[0]!.id))).toBe("409 calendar_write_left");
  });

  it("chains a change behind the device's own write still owed, and refuses one behind a refused write", async () => {
    const w = await world();
    await recordCalendarWrite(ctx(w.accountId), "press-a", update(w, { title: "One" }));
    const second = await recordCalendarWrite(ctx(w.accountId), "press-b", update(w, { title: "Two" }, w.updatedAt, "press-a"));
    const rows = await rowsOf(w.accountId);
    expect(second.answer.write!.state).toBe("pending");
    expect((rows[1]!.payload as { after: string }).after).toBe(rows[0]!.id);
    const v = await world();
    const stale = new Date(Date.parse(v.updatedAt) - 60_000).toISOString();
    await recordCalendarWrite(ctx(v.accountId), "press-c", update(v, { title: "Stale" }, stale));
    const next = await recordCalendarWrite(ctx(v.accountId), "press-d", update(v, { title: "After" }, stale, "press-c"));
    expect(next.answer.write).toMatchObject({ state: "refused", reason: "earlier_refused" });
  });

  const NOBODY = { organizer: null, guests: [] };

  it("keeps the strict version for an offline removal that does not say whom it tells", async () => {
    const w = await world({ provider: "caldav" });
    const made = create(w, { title: "Offline plan" });
    await recordCalendarWrite(ctx(w.accountId), "press-a", made);
    const [held] = await db.select({ updatedAt: calEvents.updatedAt }).from(calEvents).where(eq(calEvents.id, made.eventId));
    const removed = await recordCalendarWrite(ctx(w.accountId), "press-b", {
      kind: "calendar_event_delete", eventId: made.eventId, base: held!.updatedAt.toISOString(), scope: { kind: "record" }, after: "press-a",
    });
    expect(removed.answer.write).toMatchObject({ state: "refused", reason: "version_stale" });
  });

  it.each([
    ["pending", true],
    ["pending", false],
    ["applied", true],
    ["applied", false],
  ] as const)(
    "never lets a removal take a newer version the mirror holds of an event a provider served (its own earlier write %s, an audience of none: %s)",
    async (timing, said) => {
      const w = await world();
      await recordCalendarWrite(ctx(w.accountId), "press-a", update(w, { title: "One" }));
      // Someone else changed the event at the provider; the mirror read it in.
      const newer = new Date(Date.parse(w.updatedAt) + 60_000);
      await db.update(calEvents).set({ versionTag: '"v9"', updatedAt: newer }).where(eq(calEvents.id, w.eventId));
      if (timing === "applied")
        await db.update(calWrites).set({ state: "applied", updatedAt: newer }).where(and(eq(calWrites.accountId, w.accountId), eq(calWrites.idempotencyKey, "press-a")));
      const removed = await recordCalendarWrite(ctx(w.accountId), "press-b", {
        kind: "calendar_event_delete", eventId: w.eventId, base: w.updatedAt, scope: { kind: "record" }, after: "press-a",
        ...(said && { audience: NOBODY }),
      });
      expect(removed.answer.write).toMatchObject({ state: "refused", reason: "version_stale" });
    },
  );

  it.each([true, false])(
    "still refuses a removal that tells guests on an older copy, behind the device's own write too (with its audience: %s)",
    async (withAudience) => {
      const w = await world({ myAnswer: "accepted" });
      const [{ address: organizer }] = await db.select({ address: mailboxes.address }).from(mailboxes)
        .where(eq(mailboxes.accountId, w.accountId));
      const guest = ["guest", "example.test"].join("@");
      await db.update(calEvents).set({ organizer }).where(eq(calEvents.id, w.eventId));
      await db.insert(calAttendees).values([
        { accountId: w.accountId, eventId: w.eventId, address: organizer, role: "required", answer: "accepted" },
        { accountId: w.accountId, eventId: w.eventId, address: guest, role: "required", answer: "none" },
      ]);
      const audience = { organizer, guests: [guest] };
      await recordCalendarWrite(ctx(w.accountId), "press-a", { ...update(w, { title: "One" }), audience });
      // Someone else changed the event at the provider since the device read it.
      await db.update(calEvents).set({ versionTag: '"v9"', updatedAt: new Date(Date.parse(w.updatedAt) + 60_000) }).where(eq(calEvents.id, w.eventId));
      const removed = await recordCalendarWrite(ctx(w.accountId), "press-b", {
        kind: "calendar_event_delete", eventId: w.eventId, base: w.updatedAt, scope: { kind: "record" }, after: "press-a",
        ...(withAudience && { audience }),
      });
      expect(removed.answer.write).toMatchObject({ state: "refused", reason: "version_stale" });
    },
  );

  it.each([null, "sharer@example.test"])("refuses replacing guests of a shared copy with organizer %s", async (organizer) => {
    const w = await world({ provider: "caldav", access: "writer", organizer });
    const guest = { address: "guest@example.test", name: null, role: "required" as const };
    await expect(recordCalendarWrite(ctx(w.accountId), "guests", update(w, { invitees: [guest] })))
      .rejects.toMatchObject({ code: "calendar_read_only" });
    expect(await rowsOf(w.accountId)).toEqual([]);
  });

  it("withholds ownership and Hide for a CalDAV object with conflicting organizers", async () => {
    const organizer = "principal@example.test";
    const w = await world({ provider: "caldav", organizer, myAnswer: "none" });
    await db.update(calConnections).set({ organizerAddresses: [organizer] }).where(eq(calConnections.id, w.connectionId));
    await db.update(calEvents).set({ original: [
      "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:uid-1", "DTSTAMP:20261101T000000Z",
      "DTSTART:20261118T090000Z", "DTEND:20261118T100000Z",
      `ORGANIZER:mailto:${organizer}`, "ORGANIZER:mailto:someone-else@example.test",
      "ATTENDEE:mailto:attendee@example.test", "END:VEVENT", "END:VCALENDAR", "",
    ].join("\r\n") }).where(eq(calEvents.id, w.eventId));
    const row = (await CALENDAR_BUILDERS.calendar_event(db, w.accountId, [w.eventId])).get(w.eventId);
    expect(row).toMatchObject({ ownOrganizer: false, organizer: null });
    expect(row?.hideAttendee).toBeUndefined();
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "edit", update(w, { title: "Changed" })))).toBe("409 calendar_read_only");
  });

  it("requires the stored CalDAV object for a shared time edit with guests", async () => {
    const w = await world({ provider: "caldav", access: "writer" });
    await db.insert(calAttendees).values({
      accountId: w.accountId, eventId: w.eventId, address: "guest@example.test", role: "required", answer: "none",
    });
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "shared-time", update(w, { title: "Changed" }))))
      .toBe("409 calendar_read_only");
    expect(await rowsOf(w.accountId)).toEqual([]);
  });

  it("projects a verified calendar principal as the organizer of a shared event", async () => {
    const address = ["calendar-principal", "example.test"].join("@");
    const w = await world({ provider: "caldav", access: "writer", organizer: address.toUpperCase(), myAnswer: "none" });
    await db.update(calConnections).set({ principal: address }).where(eq(calConnections.id, w.connectionId));
    const rows = await CALENDAR_BUILDERS.calendar_event(db, w.accountId, [w.eventId]);
    expect(rows.get(w.eventId)).toMatchObject({ ownOrganizer: true });
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "rename-own", update(w, { title: "Changed" })))).toBe("accepted");
  });

  it.each(["owner", "writer"])("treats a verified organizer address as authority on its own calendar connection (%s calendar)", async (access) => {
    const organizer = ["other-calendar-address", "example.test"].join("@");
    const own = await world({ provider: "caldav", access, organizer, myAnswer: "none" });
    const other = await world({ provider: "caldav", access, organizer, myAnswer: "none" });
    await db.update(calConnections).set({ organizerAddresses: [organizer] }).where(eq(calConnections.id, own.connectionId));
    const shown = (await CALENDAR_BUILDERS.calendar_event(db, own.accountId, [own.eventId])).get(own.eventId);
    expect(shown).toMatchObject({ ownOrganizer: true });
    expect(shown?.hideAttendee).toBeUndefined();
    expect(await refusal(recordCalendarWrite(ctx(own.accountId), "rename-own", update(own, { title: "Changed" })))).toBe("accepted");
    // Without that address the event is someone else's invitation on the account's own calendar; a shared calendar it writes holds none.
    expect(await refusal(recordCalendarWrite(ctx(other.accountId), "rename-other", update(other, { title: "Changed" }))))
      .toBe(access === "owner" ? "409 calendar_read_only" : "accepted");
  });

  it.each(["caldav", "google", "microsoft"])("records changes to another organizer's event on a writable %s calendar", async (provider) => {
    const organizer = ["sharer", "example.test"].join("@");
    const writable = await world({ provider, access: "writer", organizer });
    const reader = await world({ provider, access: "reader", organizer });
    const invitation = await world({ provider, access: "writer", organizer, myAnswer: "accepted" });
    expect(await refusal(recordCalendarWrite(ctx(writable.accountId), "edit", update(writable, { title: "Changed" })))).toBe("accepted");
    expect(await refusal(recordCalendarWrite(ctx(reader.accountId), "edit", update(reader, { title: "Changed" })))).toBe("409 calendar_read_only");
    // A shared CalDAV calendar the account writes holds no invitation; Google and Microsoft keep the attendee's copy to its answer.
    expect(await refusal(recordCalendarWrite(ctx(invitation.accountId), "edit", update(invitation, { title: "Changed" }))))
      .toBe(provider === "caldav" ? "accepted" : "409 calendar_read_only");
    expect(await rowsOf(writable.accountId)).toMatchObject([{ op: "update", state: "pending" }]);
  });

  it.each(["caldav", "google", "microsoft"])("keeps an invitation with an unknown attendee address view only on an owned %s calendar", async (provider) => {
    const organizer = ["sharer", "example.test"].join("@");
    const unknown = ["unrecognized", "example.test"].join("@");
    for (const access of ["owner", "writer"]) {
      const w = await world({ provider, access, organizer });
      if (access === "writer" && provider !== "caldav") {
        await db.update(calEvents).set({ calendarOrganizer: true }).where(eq(calEvents.id, w.eventId));
      }
      await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: unknown, role: "required", answer: "none" });
      const c = ctx(w.accountId);
      const expected = access === "owner" ? "409 calendar_read_only" : "accepted";
      expect(await refusal(recordCalendarWrite(c, "edit", {
        ...update(w, { title: "Changed" }), audience: { organizer, guests: [unknown] },
      }))).toBe(expected);
      expect(await refusal(recordCalendarWrite(c, "remove", {
        kind: "calendar_event_delete", eventId: w.eventId, base: w.updatedAt, scope: { kind: "record" },
        audience: { organizer, guests: [unknown] },
      }))).toBe(expected);
    }
  });

  it.each(["caldav", "google", "microsoft"].flatMap((provider) =>
    (["update", "delete"] as const).flatMap((op) =>
      ["external", "unreadable"].map((organizerKind) => ({ provider, op, organizerKind })),
    ),
  ))("refuses a $provider $op on an owned calendar with an $organizerKind organizer and no stored guests", async ({ provider, op, organizerKind }) => {
    const organizer = organizerKind === "external" ? ["sharer", "example.test"].join("@") : "";
    const w = await world({ provider, organizer });
    if (provider === "caldav") {
      const original = [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//EN", "BEGIN:VEVENT",
        "UID:uid-1", "DTSTAMP:20261118T080000Z", "DTSTART:20261118T090000Z", "DTEND:20261118T100000Z",
        `ORGANIZER:${organizer ? `mailto:${organizer}` : "urn:uuid:unreadable"}`,
        "END:VEVENT", "END:VCALENDAR", "",
      ].join("\r\n");
      await db.update(calEvents).set({ original }).where(eq(calEvents.id, w.eventId));
    }
    const act = op === "update"
      ? update(w, { title: "Changed" })
      : { kind: "calendar_event_delete", eventId: w.eventId, base: w.updatedAt, scope: { kind: "record" } };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), op, act))).toBe("409 calendar_read_only");
    expect(await rowsOf(w.accountId)).toEqual([]);
  });

  it.each(["an address the account does not hold", "a line that names no mail address"] as const)("records an update and a removal on a shared CalDAV calendar the account writes for an event that names the account as an invitee, organized under %s", async (organizerKind) => {
    const sharer = ["sharer", "example.test"].join("@");
    const readable = organizerKind.startsWith("an address");
    const w = await world({ provider: "caldav", access: "writer", organizer: readable ? sharer : null, myAnswer: "none" });
    const [box] = await db.select({ address: mailboxes.address }).from(mailboxes).where(eq(mailboxes.accountId, w.accountId));
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: box!.address, role: "required", answer: "none" });
    {
      await db.update(calEvents).set({ original: [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//EN", "BEGIN:VEVENT",
        "UID:uid-1", "DTSTAMP:20261118T080000Z", "DTSTART:20261118T090000Z", "DTEND:20261118T100000Z",
        readable ? `ORGANIZER;CN=Sharer:mailto:${sharer}` : `ORGANIZER;CN=Sharer;EMAIL=${sharer}:/1234567/principal/`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${box!.address}`,
        "END:VEVENT", "END:VCALENDAR", "",
      ].join("\r\n") }).where(eq(calEvents.id, w.eventId));
    }
    const c = ctx(w.accountId);
    expect(await refusal(recordCalendarWrite(c, "edit", update(w, { title: "Changed" })))).toBe("accepted");
    expect(await refusal(recordCalendarWrite(c, "remove", {
      kind: "calendar_event_delete", eventId: w.eventId, base: w.updatedAt, scope: { kind: "record" },
      ...(readable && { audience: { organizer: sharer, guests: [box!.address] } }),
    }))).toBe("accepted");
    expect((await rowsOf(w.accountId)).map(({ op, state, refusal }) => ({ op, state, refusal }))).toEqual([
      { op: "update", state: "pending", refusal: null }, { op: "delete", state: "pending", refusal: null },
    ]);
  });

  it("takes an event on the account's own CalDAV calendar for its own where the organizer line names a principal's path and carries one of the connection's addresses", async () => {
    const identity = ["calendar-identity", "example.test"].join("@");
    const guest = ["guest", "example.test"].join("@");
    const made = async (address: string) => {
      const w = await world({ provider: "caldav" });
      await db.update(calConnections).set({ organizerAddresses: [identity] }).where(eq(calConnections.id, w.connectionId));
      await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: guest, role: "required", answer: "none" });
      await db.update(calEvents).set({ original: [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//EN", "BEGIN:VEVENT",
        "UID:uid-1", "DTSTAMP:20261118T080000Z", "DTSTART:20261118T090000Z", "DTEND:20261118T100000Z",
        `ORGANIZER;CN=Me;EMAIL=${address}:/1234567/principal/`, `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
        "END:VEVENT", "END:VCALENDAR", "",
      ].join("\r\n") }).where(eq(calEvents.id, w.eventId));
      return w;
    };
    const own = await made(identity);
    const row = (await CALENDAR_BUILDERS.calendar_event(db, own.accountId, [own.eventId])).get(own.eventId);
    expect(row).toMatchObject({ ownOrganizer: true, organizer: { address: identity } });
    expect(await refusal(recordCalendarWrite(ctx(own.accountId), "edit", {
      ...update(own, { title: "Changed" }), audience: { organizer: identity, guests: [guest] },
    }))).toBe("accepted");
    // The same line with someone else's address is their invitation.
    const theirs = await made(["someone-else", "example.test"].join("@"));
    const other = (await CALENDAR_BUILDERS.calendar_event(db, theirs.accountId, [theirs.eventId])).get(theirs.eventId);
    expect(other?.ownOrganizer).toBeUndefined();
    expect(await refusal(recordCalendarWrite(ctx(theirs.accountId), "edit", update(theirs, { title: "Changed" })))).toBe("409 calendar_read_only");
  });

  it("refuses an invitation answer on an owned calendar without a stored answer", async () => {
    const organizer = ["sharer", "example.test"].join("@");
    const guest = ["unrecognized", "example.test"].join("@");
    const w = await world({ organizer });
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: guest, role: "required", answer: "none" });
    const act = { kind: "calendar_event_answer", eventId: w.eventId, base: w.updatedAt, scope: { kind: "record" }, answer: "accepted" };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "answer", act))).toBe("409 calendar_read_only");
    expect(await rowsOf(w.accountId)).toEqual([]);
  });

  it.each(["caldav", "google", "microsoft"].flatMap((provider) =>
    (["update", "delete"] as const).map((op) => ({ provider, op })),
  ))("records a $provider $op when the account organized the meeting and is listed as an attendee", async ({ provider, op }) => {
    const w = await world({ provider, myAnswer: "accepted" });
    const [{ address: organizer }] = await db.select({ address: mailboxes.address }).from(mailboxes)
      .where(eq(mailboxes.accountId, w.accountId));
    const guest = ["guest", "example.test"].join("@");
    const original = [
      "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//EN", "BEGIN:VEVENT",
      "UID:uid-1", "DTSTAMP:20261118T080000Z", "DTSTART:20261118T090000Z", "DTEND:20261118T100000Z",
      `ORGANIZER:mailto:${organizer}`, `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${organizer}`, `ATTENDEE:mailto:${guest}`,
      "END:VEVENT", "END:VCALENDAR", "",
    ].join("\r\n");
    await db.update(calEvents).set({ organizer, original: provider === "caldav" ? original : null })
      .where(eq(calEvents.id, w.eventId));
    await db.insert(calAttendees).values([
      { accountId: w.accountId, eventId: w.eventId, address: organizer, role: "required", answer: "accepted" },
      { accountId: w.accountId, eventId: w.eventId, address: guest, role: "required", answer: "none" },
    ]);
    const audience = { organizer, guests: [guest] };
    const act = op === "update"
      ? { ...update(w, { title: "Changed" }), audience }
      : { kind: "calendar_event_delete", eventId: w.eventId, base: w.updatedAt, scope: { kind: "record" }, audience };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), op, act))).toBe("accepted");
    expect(await rowsOf(w.accountId)).toMatchObject([{ op, state: "pending" }]);
  });

  it("refuses what the account may not write, and writes nothing for it", async () => {
    const w = await world();
    const other = await world();
    const cases: [string, () => Promise<unknown>][] = [
      ["another account's calendar", () => recordCalendarWrite(ctx(w.accountId), "k1", create(other))],
      ["another account's event", () => recordCalendarWrite(ctx(w.accountId), "k2", update(other, { title: "x" }))],
      ["a calendar shared to look at", async () => { const r = await world({ access: "reader" }); return recordCalendarWrite(ctx(r.accountId), "k3", create(r)); }],
      ["a subscription", async () => { const r = await world({ provider: "ics" }); return recordCalendarWrite(ctx(r.accountId), "k4", create(r)); }],
      ["someone else's invitation", async () => { const r = await world({ organizer: "anna@example.test", myAnswer: "none" }); return recordCalendarWrite(ctx(r.accountId), "k5", update(r, { title: "x" })); }],
      ["an answer to the account's own event", () => recordCalendarWrite(ctx(w.accountId), "k6", { kind: "calendar_event_answer", eventId: w.eventId, base: w.updatedAt, scope: { kind: "record" }, answer: "accepted" })],
      ["a connection signed out", async () => { const r = await world({ status: "reconnect" }); return recordCalendarWrite(ctx(r.accountId), "k7", create(r)); }],
      ["a connection being removed", async () => { const r = await world({ status: "removing" }); return recordCalendarWrite(ctx(r.accountId), "k8", create(r)); }],
    ];
    const got: [string, string][] = [];
    for (const [name, p] of cases) got.push([name, await refusal(p())]);
    expect(got).toEqual([
      ["another account's calendar", "404 not_found"],
      ["another account's event", "404 not_found"],
      ["a calendar shared to look at", "409 calendar_read_only"],
      ["a subscription", "409 calendar_read_only"],
      ["someone else's invitation", "409 calendar_read_only"],
      ["an answer to the account's own event", "409 calendar_read_only"],
      ["a connection signed out", "409 calendar_connection_stopped"],
      ["a connection being removed", "409 calendar_connection_stopped"],
    ]);
    expect((await rowsOf(w.accountId)).length + (await rowsOf(other.accountId)).length).toBe(0);
  });

  it("records an act on a whole series and an answer to a repeating invitation, and refuses every act no series write makes: one changed day as a record of its own, a new start or repeat for a series with changed days, a series of listed days", async () => {
    const w = await world({ provider: "caldav" });
    const member = `https://dav.example.test/cal/${w.accountId.slice(0, 6)}/weekly.ics`;
    const stored = (values: Partial<typeof calEvents.$inferInsert>) => db.insert(calEvents).values({
      accountId: w.accountId, calendarId: w.calendarId, providerId: member, versionTag: '"w1"', uid: "weekly@example.test", title: "Weekly kiln",
      startKind: "instant", startLocal: "20261118T090000Z", endKind: "instant", endLocal: "20261118T100000Z",
      startsAt: new Date("2026-11-18T09:00:00Z"), endsAt: new Date("2026-11-18T10:00:00Z"), ...values,
    }).returning({ id: calEvents.id, updatedAt: calEvents.updatedAt }).then((r) => r[0]!);
    // A series in a shape its server was proven to keep: Wednesdays at 10:00 in Zurich (09:00 UTC).
    const zurich = { startKind: "zoned", startLocal: "20261118T100000", startZone: "Europe/Zurich", endKind: "zoned", endLocal: "20261118T110000", endZone: "Europe/Zurich" };
    const original = weeklyOriginal("20261118T100000", "20261118T110000", "FREQ=WEEKLY", [
      "BEGIN:VEVENT", "UID:weekly@example.test", "DTSTAMP:20261101T000000Z",
      "RECURRENCE-ID;TZID=Europe/Zurich:20261125T100000", "DTSTART:20261125T140000Z", "DTEND:20261125T150000Z",
      "END:VEVENT",
    ]);
    const series = await stored({ repeatRule: "FREQ=WEEKLY", endsAt: null, original, ...zurich });
    const day = await stored({
      recurrenceId: "20261125T090000Z", occurrenceAt: new Date("2026-11-25T09:00:00Z"), title: "Weekly kiln, moved",
      startLocal: "20261125T140000Z", endLocal: "20261125T150000Z", startsAt: new Date("2026-11-25T14:00:00Z"), endsAt: new Date("2026-11-25T15:00:00Z"),
    });
    const dated = await stored({ providerId: `${member}.dates`, uid: "dates@example.test", addedDates: [{ kind: "instant", value: "20261202T090000Z" }] });
    const on = (e: { id: string; updatedAt: Date }) => ({ eventId: e.id, base: e.updatedAt.toISOString() });
    const later: Partial<CalendarEventFields> = { start: { kind: "instant", value: "20261118T110000Z" }, end: { kind: "instant", value: "20261118T120000Z" } };
    const acts: [string, CalendarEventAct][] = [
      ["one changed day removed", { kind: "calendar_event_delete", ...on(day), scope: { kind: "record" } }],
      ["one changed day retitled", { kind: "calendar_event_update", ...on(day), scope: { kind: "record" }, change: { title: "Only that day" } }],
      ["the series at a new time", { kind: "calendar_event_update", ...on(series), scope: { kind: "record" }, change: later }],
      ["the series' repeat taken off", { kind: "calendar_event_update", ...on(series), scope: { kind: "record" }, change: { repeat: null } }],
      ["the series removed", { kind: "calendar_event_delete", ...on(series), scope: { kind: "record" } }],
      ["an event with days added retitled", { kind: "calendar_event_update", ...on(dated), scope: { kind: "record" }, change: { title: "x" } }],
    ];
    const got: [string, string][] = [];
    for (const [name, act] of acts) got.push([name, await refusal(recordCalendarWrite(ctx(w.accountId), `s-${got.length}`, act))]);
    // The whole series removed, changed days and all, is recorded: the drain sends it where the series' repeat is proven at its provider.
    expect(got).toEqual(acts.map(([name]) => [name, name === "the series removed" ? "accepted" : "400 validation_failed"]));
    // An invitation to a repeating event is answered, for the whole series and for one day of it.
    const inv = await world({ provider: "caldav", organizer: "anna@example.test", myAnswer: "none" });
    await db.update(calEvents).set({ repeatRule: "FREQ=DAILY;COUNT=5", ...zurich }).where(eq(calEvents.id, inv.eventId));
    const answer = (scope: { kind: "record" } | { kind: "occurrence"; at: string }): CalendarEventAct =>
      ({ kind: "calendar_event_answer", eventId: inv.eventId, base: inv.updatedAt, scope, answer: "accepted" });
    expect(await refusal(recordCalendarWrite(ctx(inv.accountId), "s-answer", answer({ kind: "record" })))).toBe("accepted");
    expect(await refusal(recordCalendarWrite(ctx(inv.accountId), "s-answer-day", answer({ kind: "occurrence", at: String(Date.UTC(2026, 10, 19, 9)) })))).toBe("accepted");
    expect((await rowsOf(w.accountId)).map((r) => [r.key, r.op, r.state])).toEqual([["s-4", "delete", "pending"]]);
    expect((await rowsOf(inv.accountId)).map((r) => [r.key, r.op, r.state])).toEqual([["s-answer", "answer", "pending"], ["s-answer-day", "answer", "pending"]]);
  });

  it("records a day's change, a day's removal and the removal of a day with the days after it on a series' own row, and refuses a day of one event, a day's repeat or invitees, and a day named by no key", async () => {
    const w = await world({ provider: "caldav" });
    const [series] = await db.insert(calEvents).values({
      accountId: w.accountId, calendarId: w.calendarId, providerId: `https://dav.example.test/cal/${w.accountId.slice(0, 6)}/weekly.ics`, versionTag: '"w1"',
      uid: "weekly@example.test", title: "Weekly kiln", startKind: "zoned", startLocal: "20261123T090000", startZone: "Europe/Zurich",
      endKind: "zoned", endLocal: "20261123T100000", endZone: "Europe/Zurich", startsAt: new Date("2026-11-23T08:00:00Z"), endsAt: null, repeatRule: "FREQ=WEEKLY;BYDAY=MO",
      original: weeklyOriginal("20261123T090000", "20261123T100000", "FREQ=WEEKLY;BYDAY=MO"),
    }).returning({ id: calEvents.id, updatedAt: calEvents.updatedAt });
    const on = (e: { id: string; updatedAt: Date | string }) => ({ eventId: e.id, base: typeof e.updatedAt === "string" ? e.updatedAt : e.updatedAt.toISOString() });
    const day = String(Date.UTC(2026, 11, 7, 8));
    const taken: [string, CalendarEventAct][] = [
      ["a day changed", { kind: "calendar_event_update", ...on(series!), scope: { kind: "occurrence", at: day }, change: { title: "Glaze day" } }],
      ["a day removed", { kind: "calendar_event_delete", ...on(series!), scope: { kind: "occurrence", at: day } }],
      ["a day and the days after it removed", { kind: "calendar_event_delete", ...on(series!), scope: { kind: "following", at: day } }],
    ];
    const refused: [string, CalendarEventAct][] = [
      ["a day of one event", { kind: "calendar_event_update", ...on({ id: w.eventId, updatedAt: w.updatedAt }), scope: { kind: "occurrence", at: day }, change: { title: "x" } }],
      ["a day's repeat", { kind: "calendar_event_update", ...on(series!), scope: { kind: "occurrence", at: day }, change: { repeat: "FREQ=DAILY" } }],
      ["a day's invitees", { kind: "calendar_event_update", ...on(series!), scope: { kind: "occurrence", at: day }, change: { invitees: [] } }],
      ["a day named by no key", { kind: "calendar_event_delete", ...on(series!), scope: { kind: "occurrence", at: "next monday" } }],
    ];
    const got: [string, string][] = [];
    for (const [name, act] of [...taken, ...refused]) got.push([name, await refusal(recordCalendarWrite(ctx(w.accountId), `d-${got.length}`, act))]);
    expect(got).toEqual([...taken.map(([name]) => [name, "accepted"]), ...refused.map(([name]) => [name, "400 validation_failed"])]);
    expect((await rowsOf(w.accountId)).map((r) => [r.op, r.state, r.base, r.eventId])).toEqual([
      ["update", "pending", '"w1"', series!.id], ["delete", "pending", '"w1"', series!.id], ["delete", "pending", '"w1"', series!.id],
    ]);
  });

  /** A CalDAV series of ten Mondays at 09:00 in Zurich from 23 November 2026, a reminder 15 minutes before, as a reading stored it. */
  async function weekly(w: World, more: Partial<typeof calEvents.$inferInsert> = {}) {
    const [series] = await db.insert(calEvents).values({
      accountId: w.accountId, calendarId: w.calendarId, providerId: `https://dav.example.test/cal/${w.accountId.slice(0, 6)}/term.ics`, versionTag: '"w1"',
      uid: `term-${w.accountId.slice(0, 6)}@example.test`, title: "Wheel class", place: "Studio 2", startKind: "zoned", startLocal: "20261123T090000", startZone: "Europe/Zurich",
      endKind: "zoned", endLocal: "20261123T100000", endZone: "Europe/Zurich", startsAt: new Date("2026-11-23T08:00:00Z"), endsAt: new Date("2027-01-25T09:00:00Z"),
      repeatRule: "FREQ=WEEKLY;BYDAY=MO;COUNT=10", ...more,
    }).returning({ id: calEvents.id, updatedAt: calEvents.updatedAt });
    await db.insert(calAlarms).values({ accountId: w.accountId, eventId: series!.id, calendarId: null, minutesBefore: 15, method: "notice" });
    return series!;
  }
  const DEC_14 = String(Date.UTC(2026, 11, 14, 8));
  const following = (series: { id: string; updatedAt: Date }, newEventId: string, change: Partial<CalendarEventFields>, base = series.updatedAt.toISOString()): CalendarEventAct =>
    ({ kind: "calendar_event_update", eventId: series.id, base, scope: { kind: "following", at: DEC_14, newEventId }, change });

  async function daily(provider: string, kind: "floating" | "zoned") {
    const w = await world({ provider });
    const zone = kind === "floating" ? null : "Europe/Zurich";
    const start = "20261218T000100", end = "20261218T010100", rule = "FREQ=DAILY;COUNT=3";
    const original = weeklyOriginal(start, end, rule);
    await db.update(calEvents).set({
      startKind: kind, startLocal: start, startZone: zone, endKind: kind, endLocal: end, endZone: zone,
      startsAt: new Date(Date.UTC(2026, 11, 18, zone ? -1 : 0, 1)), endsAt: new Date(Date.UTC(2026, 11, 20, zone ? 0 : 1, 1)),
      repeatRule: rule, original: provider !== "caldav" ? null : zone ? original : original.replaceAll(";TZID=Europe/Zurich", ""),
    }).where(eq(calEvents.id, w.eventId));
    await db.insert(calAlarms).values({ accountId: w.accountId, eventId: w.eventId, calendarId: null, minutesBefore: 10, method: "notice" });
    return w;
  }

  it.each([
    ["caldav", "floating"], ["google", "floating"], ["microsoft", "floating"], ["caldav", "zoned"],
  ] as const)("records the middle day alone on %s with a %s start", async (provider, kind) => {
    const w = await daily(provider, kind);
    const at = kind === "floating" ? "|20261219T0001|false" : String(Date.UTC(2026, 11, 18, 23, 1));
    const act = {
      kind: "calendar_event_update", scope: { kind: "occurrence", at }, eventId: w.eventId, base: w.updatedAt,
      change: { title: "Changed0", private: true, alarms: [10, 30] }, audience: { organizer: null, guests: [] },
    };
    const result = await record(ctx(w.accountId), "middle-day", act);
    expect(result.answer.write).toMatchObject({ state: "pending", reason: null });
    expect(await rowsOf(w.accountId)).toMatchObject([{ op: "update", payload: { act } }]);
  });

  it("refuses a day outside the floating series and a change with the wrong guests", async () => {
    const w = await daily("caldav", "floating");
    const act = { kind: "calendar_event_update", eventId: w.eventId, base: w.updatedAt,
      change: { title: "New title" }, audience: { organizer: null, guests: [] } };
    const c = ctx(w.accountId);
    await expect(record(c, "outside", { ...act, scope: { kind: "occurrence", at: "|20261221T0001|false" } }))
      .rejects.toMatchObject({ httpStatus: 400, code: "validation_failed" });
    const result = await record(c, "wrong-guests", { ...act, scope: { kind: "occurrence", at: "|20261219T0001|false" },
      audience: { organizer: ORGANIZER, guests: [ME] } });
    expect(result.answer.write).toMatchObject({ state: "refused", reason: "version_stale" });
  });

  it("keeps the repeat checks for the whole floating series", async () => {
    const w = await daily("caldav", "floating");
    const act = { kind: "calendar_event_update", scope: { kind: "record" }, eventId: w.eventId,
      base: w.updatedAt, audience: { organizer: null, guests: [] } };
    const c = ctx(w.accountId);
    await expect(record(c, "new-rule", { ...act, change: { repeat: "FREQ=DAILY;COUNT=4" } }))
      .rejects.toMatchObject({ httpStatus: 400, code: "validation_failed", details: { reason: "repeat_unsupported" } });
    const result = await record(c, "new-title", { ...act, change: { title: "New title" } });
    expect(result.answer.write).toMatchObject({ state: "pending", reason: null });
  });

  it.each(["caldav", "google", "microsoft"])("records the three scopes of a timed series owned by this account on %s", async (provider) => {
    const w = await world({ provider });
    const owner = ["owner", "example.test"].join("@");
    const guest = ["guest", "example.test"].join("@");
    await db.update(calConnections).set({ principal: owner }).where(eq(calConnections.id, w.connectionId));
    const series = await weekly(w, { organizer: owner });
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: series.id, address: guest, name: "Guest", role: "required", answer: "accepted" });
    const c = ctx(w.accountId);
    const act = { kind: "calendar_event_update" as const, eventId: series.id, base: series.updatedAt.toISOString(),
      change: { title: "New firing" }, audience: { organizer: owner, guests: [guest] } };
    const wrong = await record(c, "wrong-audience", { ...act, scope: { kind: "occurrence", at: DEC_14 }, audience: { organizer: owner, guests: [] } });
    expect(wrong.answer.write).toMatchObject({ state: "refused", reason: "version_stale" });
    const scopes = [{ kind: "record" }, { kind: "occurrence", at: DEC_14 }, { kind: "following", at: DEC_14, newEventId: randomUUID() }];
    for (const scope of scopes) {
      const sent = await record(c, scope.kind, { ...act, scope });
      expect(sent.answer.write).toMatchObject({ state: "pending", reason: null });
      expect((await record(c, scope.kind, { ...act, scope })).answer.write).toEqual(sent.answer.write);
    }
  });

  it("keeps a booked room in a guest change from an app that does not know rooms (2.1.4 writes back only the people it can change)", async () => {
    const w = await world({ provider: "google" });
    const owner = ["owner", "example.test"].join("@");
    const guest = ["guest", "example.test"].join("@");
    const room = ["kiln-room", "resource.example.test"].join("@");
    const added = ["added", "example.test"].join("@");
    await db.update(calConnections).set({ principal: owner }).where(eq(calConnections.id, w.connectionId));
    await db.update(calEvents).set({ organizer: owner }).where(eq(calEvents.id, w.eventId));
    await db.insert(calAttendees).values([
      { accountId: w.accountId, eventId: w.eventId, address: guest, name: "Guest", role: "required", answer: "accepted" },
      { accountId: w.accountId, eventId: w.eventId, address: room, name: "Kiln room", role: "resource", answer: "accepted" },
    ]);
    // 2.1.4's editor: the room was shown for information and left out of what it wrote back.
    const legacy = { ...update(w, { invitees: [{ address: guest, name: "Guest", role: "required" }, { address: added, name: null, role: "required" }] }),
      audience: { organizer: owner, guests: [guest, room] } };
    expect((await record(ctx(w.accountId), "legacy-guests", legacy, { proven: DAV_PROVEN })).answer.write).toMatchObject({ state: "pending" });
    // An app that sent the room as a plain guest still writes it as the room it is.
    const plain = { ...update(w, { invitees: [{ address: room, name: "Kiln room", role: "optional" }] }), audience: { organizer: owner, guests: [guest, room] } };
    await record(ctx(w.accountId), "plain-room", plain, { proven: DAV_PROVEN });
    const written = (await rowsOf(w.accountId)).map((r) => (r.payload as { act: { change: { invitees: unknown[] } } }).act.change.invitees);
    expect(written).toEqual([
      [{ address: guest, name: "Guest", role: "required" }, { address: added, name: null, role: "required" }, { address: room, name: "Kiln room", role: "required", resource: true }],
      [{ address: room, name: "Kiln room", role: "required", resource: true }],
    ]);
  });

  it("carries a booked room into the days a Google series continues from as a room, never as an optional guest", async () => {
    const w = await world({ provider: "google" });
    const owner = ["owner", "example.test"].join("@");
    const guest = ["guest", "example.test"].join("@");
    const room = ["kiln-room", "resource.example.test"].join("@");
    const listener = ["listener", "example.test"].join("@");
    await db.update(calConnections).set({ principal: owner }).where(eq(calConnections.id, w.connectionId));
    const series = await weekly(w, { organizer: owner });
    await db.insert(calAttendees).values([
      { accountId: w.accountId, eventId: series.id, address: guest, name: "Guest", role: "required", answer: "accepted" },
      { accountId: w.accountId, eventId: series.id, address: room, name: "Kiln room", role: "resource", answer: "accepted" },
      { accountId: w.accountId, eventId: series.id, address: listener, name: "Listener", role: "info", answer: "none" },
    ]);
    // Shown as a booking, apart from the person there for information alone.
    const shown = (await CALENDAR_BUILDERS.calendar_event(db, w.accountId, [series.id])).get(series.id);
    expect(shown?.invitees).toEqual(expect.arrayContaining([
      { address: room, name: "Kiln room", role: "info", answer: "accepted", resource: true },
      { address: listener, name: "Listener", role: "info", answer: "none" },
    ]));
    const act = { ...following(series, randomUUID(), { title: "New firing" }), audience: { organizer: owner, guests: [guest, listener, room] } };
    expect((await record(ctx(w.accountId), "split-room", act, { proven: DAV_PROVEN })).answer.write).toMatchObject({ state: "pending" });
    const made = (await rowsOf(w.accountId)).find((r) => r.op === "create");
    const invitees = (made!.payload as { act: { event: { invitees: unknown[] } } }).act.event.invitees;
    expect(invitees).toEqual(expect.arrayContaining([
      { address: guest, name: "Guest", role: "required" },
      { address: room, name: "Kiln room", role: "required", resource: true },
      { address: listener, name: "Listener", role: "optional" },
    ]));
    expect(invitees).toHaveLength(3);
  });

  async function weeklyWithException(
    w: World, provider: string, people: Pick<Partial<typeof calEvents.$inferInsert>, "organizer" | "myAnswer"> = {},
  ) {
    const uid = "weekly-clay";
    const shared = provider === "caldav" ? "weekly-member" : "master";
    const series = await weekly(w, { uid, providerId: shared, ...people });
    const day = "2026-12-14T08:00:00Z";
    const child = await weekly(w, {
      uid, providerId: provider === "caldav" ? shared : "exception", ...people,
      versionTag: provider === "caldav" ? '"w1"' : '"changed-1"',
      recurrenceId: DEC_14, occurrenceAt: new Date(day), repeatRule: null,
      startLocal: "20261214T110000", endLocal: "20261214T120000",
      startsAt: new Date("2026-12-14T10:00:00Z"), endsAt: new Date("2026-12-14T11:00:00Z"),
    });
    return { series, child };
  }

  it.each(["google", "microsoft"])("serves deletion scopes and records a whole-series delete on a writable shared %s calendar", async (provider) => {
    const w = await world({ provider, access: "writer" });
    const organizer = ["sharer", "example.test"].join("@");
    const principal = ["connected", "example.test"].join("@");
    await db.update(calConnections).set({ principal }).where(eq(calConnections.id, w.connectionId));
    const series = await weekly(w, { organizer, providerId: "shared-series" });
    const c = ctx(w.accountId);
    const shown = (await CALENDAR_BUILDERS.calendar_event(c.db, w.accountId, [series.id])).get(series.id);
    expect(shown).toMatchObject({ deleteMembers: [{ at: null, organizer, guests: [] }] });
    expect(shown?.deleteScopes).toContain("record");
    const result = await record(c, "remove-series", {
      kind: "calendar_event_delete", eventId: series.id, base: series.updatedAt.toISOString(),
      scope: { kind: "record" }, audience: { organizer, guests: [] },
    });
    expect(result.answer.write).toMatchObject({ state: "pending", reason: null });
  });

  it.each([
    ["google", "owner"], ["microsoft", "owner"], ["google", "writer"], ["microsoft", "writer"],
  ])("confirms all guests and holds the exact changed-event versions before cancelling a %s series with %s access", async (provider, access) => {
    const w = await world({ provider, access });
    const [host, first, second] = ["owner", "first", "second"].map((name) => [name, "example.test"].join("@"));
    await db.update(calConnections).set({ principal: access === "owner" ? host! : first! }).where(eq(calConnections.id, w.connectionId));
    const { series, child } = await weeklyWithException(w, provider, { organizer: host! });
    await db.insert(calAttendees).values([
      { accountId: w.accountId, eventId: series.id, address: first!, name: "Series guest", role: "required", answer: "accepted" },
      { accountId: w.accountId, eventId: child.id, address: second!, name: "Occurrence guest", role: "required", answer: "accepted" },
    ]);
    const c = ctx(w.accountId);
    const shown = (await CALENDAR_BUILDERS.calendar_event(c.db, w.accountId, [series.id])).get(series.id);
    expect(shown).toMatchObject({ deleteScopes: ["record"], deleteMembers: [
      { at: null, guests: [{ address: first }] }, { at: Number(DEC_14), guests: [{ address: second }] },
    ] });
    const act = { kind: "calendar_event_delete", eventId: series.id, base: series.updatedAt.toISOString(),
      scope: { kind: "record" }, cancellationMessage: "The event was cancelled" };
    const incomplete = await record(c, "incomplete-cancellation", { ...act, audience: { organizer: host, guests: [first] } });
    expect(incomplete.answer.write).toMatchObject({ state: "refused", reason: "version_stale" });
    const reviewed = await record(c, "combined-cancellation", { ...act, audience: { organizer: host, guests: [first, second] } });
    expect(reviewed.answer.write).toMatchObject({ state: "pending", reason: null });
    expect((await rowsOf(w.accountId)).find((row) => row.key === "combined-cancellation")).toMatchObject({
      base: '"w1"', payload: { seriesCancellation: { overrides: [{ id: "exception", version: '"changed-1"' }], message: act.cancellationMessage } },
    });
  });

  it.each(["caldav", "google", "microsoft"])("binds each edit of a changed occurrence to its reviewed version on %s", async (provider) => {
    const w = await world({ provider });
    const c = ctx(w.accountId);
    const { series, child } = await weeklyWithException(w, provider);
    const base = child.updatedAt.toISOString();
    const reviewed = `${base}/${series.updatedAt.toISOString()}`;
    const act = { kind: "calendar_event_update", eventId: child.id, change: { title: "Clay lesson" }, audience: { organizer: null, guests: [] } };
    for (const [scope, named] of [
      [{ kind: "occurrence", at: DEC_14 }, base],
      [{ kind: "record" }, reviewed],
      [{ kind: "following", at: DEC_14, newEventId: randomUUID() }, reviewed],
    ] as const) {
      const request = { ...act, scope, base: named };
      const answer = await record(c, scope.kind, request);
      expect(answer.answer.write).toMatchObject({ state: "pending", reason: null });
      expect((await record(c, scope.kind, request)).answer.write).toEqual(answer.answer.write);
    }
    const stale = new Date(series.updatedAt.getTime() + 10_000);
    await db.update(calEvents).set({ updatedAt: stale }).where(eq(calEvents.id, series.id));
    expect((await record(c, "stale-master", { ...act, scope: { kind: "record" }, base: reviewed })).answer.write)
      .toMatchObject({ state: "refused", reason: "version_stale" });
    const forged = { ...act, scope: { kind: "occurrence", at: String(+DEC_14 + 86_400_000) }, base };
    expect(await refusal(record(c, "wrong-day", forged))).toBe("400 validation_failed");
  });

  it.each(["caldav", "google", "microsoft"])("keeps an invitee from writing any scope of a timed series or its exception on %s", async (provider) => {
    const w = await world({ provider });
    const organizer = ["organizer", "example.test"].join("@");
    const invitee = ["invitee", "example.test"].join("@");
    await db.update(calConnections).set({ principal: invitee }).where(eq(calConnections.id, w.connectionId));
    const { series, child } = await weeklyWithException(w, provider, { organizer, myAnswer: "none" });
    await db.insert(calAttendees).values([series, child].map((event) => ({
      accountId: w.accountId, eventId: event.id, address: invitee, name: "Guest", role: "required", answer: "none",
    })));

    const earlier = series.updatedAt.toISOString();
    const selected = child.updatedAt.toISOString();
    const audience = { organizer, guests: [invitee] };
    const scopes = [{ kind: "record" }, { kind: "occurrence", at: DEC_14 }, { kind: "following", at: DEC_14, newEventId: randomUUID() }];
    for (const scope of scopes) {
      const act = { kind: "calendar_event_update", scope, audience, change: { title: "Unapproved change" } };
      expect(await refusal(record(ctx(w.accountId), `series-${scope.kind}`, { ...act, eventId: series.id, base: earlier })))
        .toBe("409 calendar_read_only");
      expect(await refusal(record(ctx(w.accountId), `exception-${scope.kind}`, {
        ...act, eventId: child.id, base: scope.kind === "occurrence" ? selected : `${selected}/${earlier}`,
      }))).toBe("409 calendar_read_only");
    }
    expect(await rowsOf(w.accountId)).toEqual([]);
  });

  it.each([["google", "reader"], ["ics", "owner"]])("refuses a paired edit on a calendar that takes no writes (%s, %s)", async (provider, access) => {
    const w = await world({ provider, access });
    const { series, child } = await weeklyWithException(w, provider);
    const act = {
      kind: "calendar_event_update", eventId: child.id, scope: { kind: "record" },
      base: `${child.updatedAt.toISOString()}/${series.updatedAt.toISOString()}`,
      audience: { organizer: null, guests: [] }, change: { title: "Unapproved change" },
    };
    expect(await refusal(record(ctx(w.accountId), "edit-read-only", act))).toBe("409 calendar_read_only");
    expect(await rowsOf(w.accountId)).toEqual([]);
  });

  it("cannot write another account's exception even with both of its versions", async () => {
    const caller = await world();
    const owner = await world();
    const { series, child } = await weeklyWithException(owner, "google");
    const act = {
      kind: "calendar_event_update", eventId: child.id, scope: { kind: "record" },
      base: `${child.updatedAt.toISOString()}/${series.updatedAt.toISOString()}`,
      audience: { organizer: null, guests: [] }, change: { title: "Unapproved change" },
    };
    expect(await refusal(record(ctx(caller.accountId), "edit-other-account", act))).toBe("404 not_found");
    expect(await rowsOf(caller.accountId)).toEqual([]);
    expect(await rowsOf(owner.accountId)).toEqual([]);
  });

  it("cannot borrow the master of an exception from a different calendar", async () => {
    const w = await world();
    const { series, child } = await weeklyWithException(w, "google");
    const [calendar] = await db.insert(calCalendars).values({
      accountId: w.accountId, connectionId: w.connectionId, providerId: "another-calendar",
      name: "Another calendar", access: "owner",
    }).returning({ id: calCalendars.id });
    const [moved] = await db.update(calEvents).set({ calendarId: calendar!.id }).where(eq(calEvents.id, child.id))
      .returning({ updatedAt: calEvents.updatedAt });
    const act = {
      kind: "calendar_event_update", eventId: child.id, scope: { kind: "record" },
      base: `${moved!.updatedAt.toISOString()}/${series.updatedAt.toISOString()}`,
      audience: { organizer: null, guests: [] }, change: { title: "Unapproved change" },
    };
    expect(await refusal(record(ctx(w.accountId), "edit-unrelated-series", act))).toBe("409 calendar_read_only");
    expect(await rowsOf(w.accountId)).toEqual([]);
  });

  it("shows scopes only on a proven personal series and keeps that condition on both parts of a split", async () => {
    const w = await world({ provider: "caldav" });
    const original = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//EN", "BEGIN:VEVENT", "UID:term",
      "DTSTAMP:20261101T000000Z", "DTSTART;VALUE=DATE:20261116", "DTEND;VALUE=DATE:20261117",
      "RRULE:FREQ=WEEKLY;COUNT=5", "SUMMARY:Kiln check", "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
    const series = await weekly(w, { uid: "term", original, startKind: "date", endKind: "date", startZone: null, endZone: null,
      startLocal: "20261116", endLocal: "20261117", startsAt: new Date("2026-11-16T00:00:00Z"), repeatRule: "FREQ=WEEKLY;COUNT=5" });
    const c = ctx(w.accountId);
    const visible = async (proven?: typeof BENCH_PROVEN_REPEATS) =>
      (await buildEvents(c.db, w.accountId, [series.id], proven)).get(series.id)?.personalSeries;
    expect(await visible()).toBeUndefined();
    await db.update(calConnections).set({ serverUrl: BENCH_CALDAV_PLACE.replace("caldav:", "http://") }).where(eq(calConnections.id, w.connectionId));
    expect(await visible()).toBeUndefined();
    expect(await visible(BENCH_PROVEN_REPEATS)).toBe(true);
    const at = String(Date.UTC(2026, 10, 30));
    const act = { kind: "calendar_event_update", eventId: series.id, base: series.updatedAt.toISOString(),
      scope: { kind: "following", at, newEventId: randomUUID() }, change: { notes: "New time for firing" }, personalSeries: true };
    expect((await record(c, "split", act, { proven: BENCH_PROVEN_REPEATS })).answer.write?.state).toBe("pending");
    const rows = await rowsOf(w.accountId);
    expect(rows.map((row) => row.payload)).toMatchObject([
      { act, part: { n: 1 } }, { part: { n: 2, from: { eventId: series.id, at, personalSeries: true } } },
    ]);
    await db.update(calEvents).set({ original: original.replace("END:VEVENT", "ATTENDEE:urn:uuid:aa\r\nEND:VEVENT") }).where(eq(calEvents.id, series.id));
    expect(await visible(BENCH_PROVEN_REPEATS)).toBeUndefined();
    expect(await refusal(record(c, "another", act, { proven: BENCH_PROVEN_REPEATS }))).toBe("409 calendar_read_only");
    expect(await rowsOf(w.accountId)).toHaveLength(2);
  });

  it("records a press on a day and the days after it as two rows: the series' end, then the new series under the device's id, standing as wanted", async () => {
    const w = await world({ provider: "caldav" });
    const series = await weekly(w);
    const newEventId = randomUUID();
    const act = following(series, newEventId, { title: "Wheel class, the new term" });
    const { answer } = await recordCalendarWrite(ctx(w.accountId), "split-1", act);
    expect(answer.write).toMatchObject({ key: "split-1", state: "pending", reason: null });
    const rows = await rowsOf(w.accountId);
    expect(rows.map((r) => [r.key, r.op, r.state, r.base, r.eventId, (r.payload as { part: unknown }).part])).toEqual([
      ["split-1", "update", "pending", '"w1"', series.id, { of: "split-1", n: 1 }],
      // The second names where it comes from, so that the new series is made from the series' own component: the series, the day, the title named.
      ["split-1:2", "create", "pending", null, newEventId, { of: "split-1", n: 2, from: { eventId: series.id, at: DEC_14, named: ["title"], confirmed: true } }],
    ]);
    expect((rows[1]!.payload as { after: string }).after).toBe(rows[0]!.id);
    // The new series as the person wants it: from that day, its title changed, what is left of the count, the series' reminder.
    const [made] = await db.select({ providerId: calEvents.providerId, title: calEvents.title, place: calEvents.place, startLocal: calEvents.startLocal, repeatRule: calEvents.repeatRule })
      .from(calEvents).where(eq(calEvents.id, newEventId));
    expect(made).toEqual({ providerId: `pending:${rows[1]!.id}`, title: "Wheel class, the new term", place: "Studio 2", startLocal: "20261214T090000", repeatRule: "FREQ=WEEKLY;COUNT=7;BYDAY=MO" });
    expect((await db.select({ m: calAlarms.minutesBefore }).from(calAlarms).where(eq(calAlarms.eventId, newEventId))).map((a) => a.m)).toEqual([15]);
    expect(answer.events.map((e) => [e.id, e.writes.map((m) => [m.key, m.part])])).toEqual([[series.id, [["split-1", 1]]], [newEventId, [["split-1:2", 2]]]]);
    // The same press again is the same receipt, and nothing more.
    expect((await recordCalendarWrite(ctx(w.accountId), "split-1", act)).answer.write).toEqual(answer.write);
    expect((await rowsOf(w.accountId)).length).toBe(2);
  });

  it("refuses a press on the series' first day and under a key with no room for its second part; carries a series' invitees to the new series; a stale press is its first part refused, and nothing is made", async () => {
    const w = await world({ provider: "caldav" });
    const series = await weekly(w);
    const first = { ...following(series, randomUUID(), { title: "x" }), scope: { kind: "following" as const, at: String(Date.UTC(2026, 10, 23, 8)), newEventId: randomUUID() } };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "first-day", first))).toBe("400 validation_failed");
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "k".repeat(CALENDAR_WRITE_LIMITS.keyChars - 1), following(series, randomUUID(), { title: "x" })))).toBe("400 idempotency_key_required");
    const v = await world({ provider: "caldav" });
    const owner = ["owner", "example.test"].join("@");
    const guest = ["anna", "example.test"].join("@");
    await db.update(calConnections).set({ principal: owner }).where(eq(calConnections.id, v.connectionId));
    const invited = await weekly(v, { organizer: owner });
    await db.insert(calAttendees).values({ accountId: v.accountId, eventId: invited.id, address: guest, name: null, role: "required", answer: "accepted" });
    const carried = randomUUID();
    const invitedAct = { ...following(invited, carried, { title: "x" }), audience: { organizer: owner, guests: [guest] } };
    expect(await refusal(recordCalendarWrite(ctx(v.accountId), "with-invitees", invitedAct))).toBe("accepted");
    expect(await db.select({ address: calAttendees.address, role: calAttendees.role, answer: calAttendees.answer }).from(calAttendees).where(eq(calAttendees.eventId, carried)))
      .toEqual([{ address: guest, role: "required", answer: "none" }]);
    const newEventId = randomUUID();
    const stale = await recordCalendarWrite(ctx(w.accountId), "stale", following(series, newEventId, { title: "x" }, new Date(series.updatedAt.getTime() - 60_000).toISOString()));
    expect(stale.answer.write).toMatchObject({ state: "refused", reason: "version_stale" });
    expect((await rowsOf(w.accountId)).map((r) => [r.key, r.state])).toEqual([["stale", "refused"]]);
    expect(await db.select({ id: calEvents.id }).from(calEvents).where(eq(calEvents.id, newEventId))).toEqual([]);
    expect((await rowsOf(v.accountId)).map((r) => r.key)).toEqual(["with-invitees", "with-invitees:2"]);
  });

  it("lets another change through where a press on a day and the days after it was refused on its only attempt, with a word that says nothing landed", async () => {
    // Its first part was answered once with a refusal that is no word for time, and another program ended the series on that
    // same day since: the end at the provider is theirs, not the press's, and nothing of the press is half carried out.
    const cases = [["read_only", "accepted"], ["timeout", "409 calendar_write_left"]] as const;
    const got: [string, string][] = [];
    for (const [word] of cases) {
      const w = await world({ provider: "caldav" });
      const series = await weekly(w);
      await recordCalendarWrite(ctx(w.accountId), `split-${word}`, following(series, randomUUID(), { title: "Wheel class, the new term" }));
      await db.update(calWrites).set({ state: "refused", refusal: word, attempts: 1 })
        .where(and(eq(calWrites.accountId, w.accountId), eq(calWrites.idempotencyKey, `split-${word}`)));
      const ended = endedRule(parseRRule("FREQ=WEEKLY;BYDAY=MO;COUNT=10")!, { kind: "zoned", wall: { year: 2026, month: 11, day: 23, hour: 9, minute: 0, second: 0 }, tzid: "Europe/Zurich" }, Number(DEC_14), intlZones())!;
      const [theirs] = await db.update(calEvents).set({ versionTag: '"w2"', repeatRule: formatRRule(ended), updatedAt: new Date(series.updatedAt.getTime() + 60_000) })
        .where(eq(calEvents.id, series.id)).returning({ updatedAt: calEvents.updatedAt });
      const removed = { kind: "calendar_event_delete", eventId: series.id, base: theirs!.updatedAt.toISOString(), scope: { kind: "record" } };
      got.push([word, await refusal(recordCalendarWrite(ctx(w.accountId), `remove-${word}`, removed))]);
    }
    expect(got).toEqual(cases);
  });

  it("never puts a press's second part back, nor lets it go alone, while its first is not done: retry the first, or let it go with both", async () => {
    const w = await world({ provider: "caldav" });
    const series = await weekly(w);
    await recordCalendarWrite(ctx(w.accountId), "pair", following(series, randomUUID(), { title: "New term" }));
    const [first, second] = await rowsOf(w.accountId);
    expect(await refusal(dismissCalendarWrite(ctx(w.accountId), second!.id))).toBe("409 calendar_write_left");
    await db.update(calWrites).set({ state: "refused", refusal: "unavailable", attempts: 8 }).where(eq(calWrites.id, first!.id));
    await db.update(calWrites).set({ state: "refused", refusal: "earlier_refused" }).where(eq(calWrites.id, second!.id));
    expect(await refusal(retryCalendarWrite(ctx(w.accountId), second!.id))).toBe("409 calendar_write_left");
    expect(await refusal(dismissCalendarWrite(ctx(w.accountId), second!.id))).toBe("409 calendar_write_left");
    await retryCalendarWrite(ctx(w.accountId), first!.id);
    expect((await rowsOf(w.accountId)).map((r) => [r.key, r.state])).toEqual([["pair", "pending"], ["pair:2", "pending"]]);
  });

  it("retries the second part of a half-done press, and lets it go with the new series' row; a first part let go takes the second with it", async () => {
    const w = await world({ provider: "caldav" });
    const series = await weekly(w);
    const newEventId = randomUUID();
    await recordCalendarWrite(ctx(w.accountId), "half", following(series, newEventId, { title: "New term" }));
    // As the drain leaves it: the series ended, the new one refused.
    await db.update(calWrites).set({ state: "applied", payload: {} }).where(and(eq(calWrites.accountId, w.accountId), eq(calWrites.idempotencyKey, "half")));
    await db.update(calWrites).set({ state: "refused", refusal: "read_only", attempts: 1 }).where(and(eq(calWrites.accountId, w.accountId), eq(calWrites.idempotencyKey, "half:2")));
    const second = (await rowsOf(w.accountId)).find((r) => r.key === "half:2")!;
    expect((await retryCalendarWrite(ctx(w.accountId), second.id)).answer.write).toMatchObject({ key: "half:2", state: "pending" });
    await db.update(calWrites).set({ state: "refused", refusal: "read_only", attempts: 1 }).where(eq(calWrites.id, second.id));
    await dismissCalendarWrite(ctx(w.accountId), second.id);
    expect((await rowsOf(w.accountId)).map((r) => [r.key, r.state])).toEqual([["half", "applied"]]);
    expect(await db.select({ id: calEvents.id }).from(calEvents).where(eq(calEvents.id, newEventId))).toEqual([]);
    expect((await db.select({ id: calEvents.id }).from(calEvents).where(eq(calEvents.id, series.id))).length).toBe(1);
    // A first part refused, the second refused with it: letting the first go takes both, and the new series' row.
    const other = randomUUID();
    await recordCalendarWrite(ctx(w.accountId), "both", following(series, other, { title: "Another term" }));
    await db.update(calWrites).set({ state: "refused", refusal: "unavailable", attempts: 8 }).where(and(eq(calWrites.accountId, w.accountId), eq(calWrites.idempotencyKey, "both")));
    await db.update(calWrites).set({ state: "refused", refusal: "earlier_refused" }).where(and(eq(calWrites.accountId, w.accountId), eq(calWrites.idempotencyKey, "both:2")));
    const head = (await rowsOf(w.accountId)).find((r) => r.key === "both")!;
    await dismissCalendarWrite(ctx(w.accountId), head.id);
    expect((await rowsOf(w.accountId)).map((r) => r.key)).toEqual(["half"]);
    expect(await db.select({ id: calEvents.id }).from(calEvents).where(eq(calEvents.id, other))).toEqual([]);
  });

  it("projects the former invitation time from the same mailbox and organizer", async () => {
    const w = await world();
    const mailbox = await mailboxAt(db, w.accountId);
    const other = await mailboxAt(db, w.accountId, "other" + "@example.test");
    const uid = "planned-meeting";
    const original = await invitationLetter(db, w.accountId, mailbox, { uid });
    await invitationLetter(db, w.accountId, other, { uid, sequence: 1, startRaw: "20261201T120000Z" });
    const current = await invitationLetter(db, w.accountId, mailbox, {
      uid, sequence: 2, startRaw: "20261201T130000Z", startsAt: new Date("2026-12-01T13:00:00Z"),
    });
    const first = (await materializeMessage(db, w.accountId, original))?.invitation;
    const update = (await materializeMessage(db, w.accountId, current))?.invitation;
    expect(update).toMatchObject({
      sequence: 2, calendarEventId: first?.calendarEventId,
      previous: { start: "20261201T100000Z", startsAt: "2026-12-01T10:00:00.000Z" },
    });
  });

  it("adds an answered invitation to the chosen calendar once and without inviting anyone", async () => {
    const w = await world({ provider: "caldav" });
    const mailbox = await mailboxAt(db, w.accountId);
    const messageId = await invitationLetter(db, w.accountId, mailbox);
    const [invitation] = await db.select().from(messageInvitations).where(eq(messageInvitations.messageId, messageId));
    const eventId = invitationCalendarId(invitation!);
    const body = { kind: "calendar_event_create", eventId, calendarId: w.calendarId, invitationMessageId: messageId,
      event: { ...FIELDS, start: { kind: "instant", value: "20261201T100000Z" },
        end: { kind: "instant", value: "20261201T110000Z" }, alarms: [] } };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "unanswered", body))).toBe("409 calendar_read_only");
    await db.update(messageInvitations).set({ answer: "tentative" }).where(eq(messageInvitations.messageId, messageId));
    const first = await recordCalendarWrite(ctx(w.accountId), "save-invitation", body);
    const again = await recordCalendarWrite(ctx(w.accountId), "save-invitation", body);
    expect(again.answer.write).toEqual(first.answer.write);
    expect(first.answer.write?.state).toBe("pending");
    expect(await rowsOf(w.accountId)).toMatchObject([{ op: "create", eventId, payload: { act: { event: { invitees: [] } } } }]);
    expect(await db.select().from(calAttendees).where(eq(calAttendees.eventId, eventId))).toEqual([]);
    const wrongStart = { ...body, event: { ...body.event, start: { kind: "instant", value: "20261201T103000Z" } } };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "different-time", wrongStart))).toBe("409 calendar_read_only");
  });

  it.each(["google", "microsoft", "caldav"])("files a changed Teams request once at the invited time on %s", async (provider) => {
    const w = await world({ provider });
    const mailbox = await mailboxAt(db, w.accountId);
    const read = readCalendar(changedTeamsRequest.lines.join("\r\n"), DEFAULT_LIMITS);
    if (!read.ok) throw new Error("Unreadable Teams fixture");
    const event = read.calendar.events[0]!;
    const start = storedTimeOf(event.start!);
    const end = storedTimeOf(event.end!);
    const messageId = await invitationLetter(db, w.accountId, mailbox, {
      uid: event.uid!, sequence: event.sequence!, startRaw: start.value, startsAt: new Date("2026-12-11T10:00:00Z"),
    });
    const [invitation] = await db.select().from(messageInvitations).where(eq(messageInvitations.messageId, messageId));
    const eventId = invitationCalendarId(invitation!);
    const body = { kind: "calendar_event_create", eventId, calendarId: w.calendarId, invitationMessageId: messageId,
      event: { ...FIELDS, title: event.summary, start, end, alarms: [] } };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "unanswered", body))).toBe("409 calendar_read_only");
    await db.update(messageInvitations).set({ answer: "accepted" }).where(eq(messageInvitations.messageId, messageId));
    const first = await recordCalendarWrite(ctx(w.accountId), "save-invitation", body);
    const again = await recordCalendarWrite(ctx(w.accountId), "save-invitation", body);
    expect(again.answer.write).toEqual(first.answer.write);
    expect(first.answer.write?.state).toBe("pending");
    expect(await rowsOf(w.accountId)).toMatchObject([{ op: "create", eventId, payload: { act: { event: { start: { zone: "Europe/Berlin", value: "20261211T110000" }, end: { zone: "Europe/Berlin", value: "20261211T120000" }, invitees: [] } } } }]);
    expect(await db.select().from(calAttendees).where(eq(calAttendees.eventId, eventId))).toEqual([]);
    const wrongStart = { ...body, event: { ...body.event, start: { kind: "instant", value: "20261211T103000Z" } } };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "different-time", wrongStart))).toBe("409 calendar_read_only");
  });

  it("adds an accepted repeating invitation to a calendar that keeps the editor's repeats", async () => {
    const w = await world({ provider: "caldav" });
    const mailbox = await mailboxAt(db, w.accountId);
    const messageId = await invitationLetter(db, w.accountId, mailbox);
    const [invitation] = await db.select().from(messageInvitations).where(eq(messageInvitations.messageId, messageId));
    const eventId = invitationCalendarId(invitation!);
    await db.update(messageInvitations).set({ answer: "accepted" }).where(eq(messageInvitations.messageId, messageId));
    const body = { kind: "calendar_event_create", eventId, calendarId: w.calendarId, invitationMessageId: messageId,
      event: { ...FIELDS, start: { kind: "instant", value: "20261201T100000Z" },
        end: { kind: "instant", value: "20261201T110000Z" }, alarms: [], repeat: "FREQ=WEEKLY;COUNT=3" } };
    const saved = await recordCalendarWrite(ctx(w.accountId), "save-series", body);
    expect(saved.answer.write?.state).toBe("pending");
    expect(await rowsOf(w.accountId)).toMatchObject([{ op: "create", eventId, payload: { act: { event: { repeat: "FREQ=WEEKLY;COUNT=3" } } } }]);
    const hourly = { ...body, event: { ...body.event, repeat: "FREQ=HOURLY;COUNT=3" } };
    await expect(recordCalendarWrite(ctx(w.accountId), "save-hourly", hourly)).rejects.toMatchObject({ details: { reason: "repeat_unsupported" } });
  });

  it.each(["accepted", "tentative", "declined"] as const)(
    "stores the mailed %s answer on the self-hosted calendar copy and never resends while filing",
    async (answer) => {
      const w = await world({ provider: "caldav" });
      const mailbox = await mailboxAt(db, w.accountId);
      const messageId = await invitationLetter(db, w.accountId, mailbox);
      const [invitation] = await db.select().from(messageInvitations).where(eq(messageInvitations.messageId, messageId));
      const eventId = invitationCalendarId(invitation!);
      const smtp = outbox();
      const answerDeps = {
        send: { openSendAdapter: smtp.factory },
        recordCalendarMailAnswer: calendarFeed.recordMailAnswer!,
      };
      const context = ctx(w.accountId);
      const first = await answerInvitation(context, { messageId, answer, basis: null, key: "reply" }, answerDeps);
      expect(first.result.status).toBe("sent");

      const act = { ...create(w, {
        start: { kind: "instant", value: "20261201T100000Z" },
        end: { kind: "instant", value: "20261201T110000Z" },
        busy: answer !== "declined", alarms: [],
      }, eventId), invitationMessageId: messageId };
      const saved = await recordCalendarWrite(context, "file-invitation", act);
      expect(saved.answer.events).toMatchObject([{ id: eventId, mailAnswer: answer, myAnswer: null }]);
      expect((await answerInvitation(context, { messageId, answer, basis: null, key: "retry" }, answerDeps)).result.status).toBe("already");
      expect(smtp.sent).toHaveLength(1);
      expect(smtp.sent[0]!.calendar?.text).toContain(`PARTSTAT=${answer.toUpperCase()}`);

      const next = answer === "tentative" ? "accepted" : "tentative";
      expect((await answerInvitation(context, { messageId, answer: next, basis: answer, key: "change-answer" }, answerDeps)).result.status).toBe("sent");
      const events = await CALENDAR_BUILDERS.calendar_event(db, w.accountId, [eventId]);
      expect(events.get(eventId)).toMatchObject({ mailAnswer: next, myAnswer: null });
      expect(smtp.sent).toHaveLength(2);
    },
  );

  it("removes an existing invitation only for a current cancellation from its organizer", async () => {
    const w = await world({ organizer: ORGANIZER, myAnswer: "accepted" });
    const mailbox = await mailboxAt(db, w.accountId);
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: ME, answer: "accepted" });
    const letter = { method: "CANCEL", uid: "uid-1", sequence: 1 } as const;
    const forged = await invitationLetter(db, w.accountId, mailbox, { ...letter, from: "unrelated" + "@example.test" });
    const cancelled = await invitationLetter(db, w.accountId, mailbox, letter);
    const act = { kind: "calendar_event_delete", eventId: w.eventId, base: w.updatedAt, scope: { kind: "record" },
      localOnly: true, cancelledBy: cancelled };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "forged-cancel", { ...act, cancelledBy: forged }))).toBe("409 calendar_read_only");
    const before = await pollOf(w);
    expect((await recordCalendarWrite(ctx(w.accountId), "remove-cancelled", act)).answer.write?.state).toBe("applied");
    expect(await pollOf(w)).toEqual(before);
    const [event] = await db.select().from(calEvents).where(eq(calEvents.id, w.eventId));
    expect(event).toMatchObject({ removedOccurrences: [""], versionTag: '"v1"' });
    await invitationLetter(db, w.accountId, mailbox, { uid: letter.uid, sequence: 2 });
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "old-cancel", act))).toBe("409 calendar_read_only");
  });

  it.each([
    { zone: "Asia/Kathmandu", clock: "20261120T1445", ends: "applied" },
    { zone: "Asia/Kathmandu", clock: "20261120T0900", ends: "409 calendar_read_only" },
    { zone: "Europe/Zurich", clock: "20261120T1000", ends: "applied" },
  ])("removes one cancelled day by a letter that names it $clock in its file's own zone, kept in $zone: $ends", async ({ zone, clock, ends }) => {
    const w = await world({ organizer: ORGANIZER, myAnswer: "accepted" });
    const mailbox = await mailboxAt(db, w.accountId);
    const { at, day } = await changedInvitation(w);
    await db.update(calEvents).set({ startKind: "zoned", startLocal: "20261120T110000", startZone: zone }).where(eq(calEvents.id, day.id));
    const [event] = await db.select({ updatedAt: calEvents.updatedAt }).from(calEvents).where(eq(calEvents.id, day.id));
    const cancelled = await invitationLetter(db, w.accountId, mailbox, { method: "CANCEL", uid: "uid-1", sequence: 1, recurrenceId: `Hill/Harbor|${clock}|false` });
    const act = { kind: "calendar_event_delete", eventId: day.id, base: event!.updatedAt.toISOString(), scope: { kind: "occurrence", at }, localOnly: true, cancelledBy: cancelled };
    const remove = () => recordCalendarWrite(ctx(w.accountId), "remove-day", act);
    expect(ends === "applied" ? (await remove()).answer.write?.state : await refusal(remove())).toBe(ends);
  });

  it.each(["absent", "foreign", "verified"] as const)("requires a verified organizer for a Google native move (%s)", async (authority) => {
    const principal = "connected@example.test";
    const organizer = authority === "verified" ? principal : authority === "foreign" ? "sharer@example.test" : null;
    const w = await world({ access: "writer", organizer });
    await db.update(calConnections).set({ principal }).where(eq(calConnections.id, w.connectionId));
    const [destination] = await db.insert(calCalendars).values({
      accountId: w.accountId, connectionId: w.connectionId, providerId: "destination", name: "Workshop", access: "owner",
    }).returning({ id: calCalendars.id });
    const move = recordCalendarWrite(ctx(w.accountId), randomUUID(), {
      kind: "calendar_event_move", eventId: w.eventId, base: w.updatedAt, toCalendarId: destination!.id,
    });
    if (authority === "verified") {
      expect((await move).answer.write?.state).toBe("pending");
      expect(await rowsOf(w.accountId)).toMatchObject([{ state: "pending" }]);
    } else {
      expect(await refusal(move)).toBe("409 calendar_read_only");
      expect(await rowsOf(w.accountId)).toEqual([]);
    }
  });

  it("rejects a copy request when the destination supports a native move", async () => {
    const principal = ["connected", "example.test"].join("@");
    const w = await world({ organizer: principal });
    await db.update(calConnections).set({ principal }).where(eq(calConnections.id, w.connectionId));
    const [calendar] = await db.insert(calCalendars).values({
      accountId: w.accountId, connectionId: w.connectionId, providerId: "destination",
      name: "Workshop", access: "owner",
    }).returning({ id: calCalendars.id });
    const act = { kind: "calendar_event_move", eventId: w.eventId, base: w.updatedAt, toCalendarId: calendar!.id };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), randomUUID(), { ...act, copyThenRemove: true }))).toBe("409 calendar_read_only");
    expect(await rowsOf(w.accountId)).toEqual([]);
    expect((await recordCalendarWrite(ctx(w.accountId), randomUUID(), act)).answer.write?.state).toBe("pending");
  });
  it("requires an explicit copy request for the older cross-account transfer path", async () => {
    const w = await world();
    const [connection] = await db.insert(calConnections).values({ accountId: w.accountId, provider: "microsoft", label: "Work" }).returning();
    const [calendar] = await db.insert(calCalendars).values({ accountId: w.accountId, connectionId: connection!.id,
      providerId: "destination", name: "Personal", access: "owner" }).returning();
    const act = { kind: "calendar_event_move", eventId: w.eventId, base: w.updatedAt, toCalendarId: calendar!.id };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), randomUUID(), act))).toBe("409 calendar_read_only");
    expect(await rowsOf(w.accountId)).toEqual([]);
    expect((await recordCalendarWrite(ctx(w.accountId), randomUUID(), { ...act, copyThenRemove: true })).answer.write?.state).toBe("pending");
    expect(await rowsOf(w.accountId)).toMatchObject([{ op: "move", state: "pending" }]);
  });
  it.each(["same", "another"])("queues a portable move to a shared writable calendar on %s connection", async (route) => {
    const w = await world();
    const connectionId = route === "same" ? w.connectionId : (await db.insert(calConnections)
      .values({ accountId: w.accountId, provider: "microsoft", label: "Work" }).returning())[0]!.id;
    const [destination] = await db.insert(calCalendars).values({
      accountId: w.accountId, connectionId, providerId: "shared", name: "Workshop", access: "writer",
    }).returning();
    const result = await recordCalendarWrite(ctx(w.accountId), randomUUID(), {
      kind: "calendar_event_move", eventId: w.eventId, base: w.updatedAt,
      toCalendarId: destination!.id, copyThenRemove: true,
    });
    expect(result.answer.write?.state).toBe("pending");
    expect(await rowsOf(w.accountId)).toMatchObject([{ op: "move", state: "pending" }]);
  });
  it.each(["same", "another"])("refuses a Google copy without portability proof on %s connection", async (route) => {
    const w = await world();
    await db.update(calEvents).set({ googleDefaultEvent: true, portableCopy: false }).where(eq(calEvents.id, w.eventId));
    const connectionId = route === "same" ? w.connectionId : (await db.insert(calConnections)
      .values({ accountId: w.accountId, provider: "microsoft", label: "Work" }).returning())[0]!.id;
    const [destination] = await db.insert(calCalendars).values({
      accountId: w.accountId, connectionId, providerId: "shared", name: "Workshop", access: "writer",
    }).returning();
    const act = { kind: "calendar_event_move", eventId: w.eventId, base: w.updatedAt,
      toCalendarId: destination!.id, copyThenRemove: true };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), randomUUID(), act))).toBe("409 calendar_read_only");
    expect(await rowsOf(w.accountId)).toEqual([]);
    expect(await eventRows(w.accountId)).toMatchObject([{ id: w.eventId, versionTag: '"v1"' }]);
  });
  it("keeps a record without proof its fields can be copied in its original calendar", async () => {
    const w = await world();
    await db.update(calEvents).set({ portableCopy: false }).where(eq(calEvents.id, w.eventId));
    const [connection] = await db.insert(calConnections).values({ accountId: w.accountId, provider: "microsoft", label: "Work" }).returning();
    const [calendar] = await db.insert(calCalendars).values({ accountId: w.accountId, connectionId: connection!.id,
      providerId: "destination", name: "Personal", access: "owner" }).returning();
    const act = { kind: "calendar_event_move", eventId: w.eventId, base: w.updatedAt, toCalendarId: calendar!.id, copyThenRemove: true };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), randomUUID(), act))).toBe("409 calendar_read_only");
    expect(await rowsOf(w.accountId)).toEqual([]);
    expect(await eventRows(w.accountId)).toMatchObject([{ id: w.eventId, versionTag: '"v1"' }]);
  });

  it("refuses new edits while a portable move is pending", async () => {
    const w = await world();
    const [connection] = await db.insert(calConnections).values({ accountId: w.accountId, provider: "microsoft", label: "Work" }).returning();
    const [calendar] = await db.insert(calCalendars).values({ accountId: w.accountId, connectionId: connection!.id,
      providerId: "destination", name: "Personal", access: "owner" }).returning();
    const act = { kind: "calendar_event_move", eventId: w.eventId, base: w.updatedAt, toCalendarId: calendar!.id, copyThenRemove: true };
    expect((await recordCalendarWrite(ctx(w.accountId), randomUUID(), act)).answer.write?.state).toBe("pending");
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), randomUUID(), update(w, { title: "New title" })))).toBe("409 calendar_write_left");
    expect(await rowsOf(w.accountId)).toMatchObject([{ op: "move", state: "pending" }]);
  });

  it("leaves invited guests in their original account when a provider cannot move their event", async () => {
    const w = await world();
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId,
      address: ["guest", "example.test"].join("@"), name: "Guest", role: "required", answer: "accepted" });
    const [connection] = await db.insert(calConnections).values({ accountId: w.accountId, provider: "microsoft", label: "Work" }).returning();
    const [calendar] = await db.insert(calCalendars).values({ accountId: w.accountId, connectionId: connection!.id,
      providerId: "destination", name: "Personal", access: "owner" }).returning();
    const answer = await refusal(recordCalendarWrite(ctx(w.accountId), randomUUID(),
      { kind: "calendar_event_move", eventId: w.eventId, base: w.updatedAt, toCalendarId: calendar!.id, copyThenRemove: true }));
    expect(answer).toBe("409 calendar_read_only");
    expect(await rowsOf(w.accountId)).toEqual([]);
  });

  it("hides an active own invitation locally without changing its answer or waking its provider", async () => {
    const w = await world({ organizer: ["organizer", "example.test"].join("@"), myAnswer: "accepted" });
    await db.update(calConnections).set({ principal: ME }).where(eq(calConnections.id, w.connectionId));
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: ME, role: "required", answer: "accepted" });
    const act = { kind: "calendar_event_delete", eventId: w.eventId, base: w.updatedAt, scope: { kind: "record" }, localOnly: true, hide: true, copy: { calendarId: w.calendarId, attendee: ME } };
    const before = await pollOf(w);
    const busy = (await CALENDAR_BUILDERS.calendar_event(ctx(w.accountId).db, w.accountId, [w.eventId])).get(w.eventId)!;
    const key = randomUUID();
    const first = await recordCalendarWrite(ctx(w.accountId), key, act);
    expect(first.answer.write?.state).toBe("applied");
    const retry = await recordCalendarWrite(ctx(w.accountId), key, act);
    expect(retry.answer.write).toEqual(first.answer.write);
    expect(retry.answer.events).toEqual(first.answer.events);
    expect(retry.seq).toBe(first.seq);
    expect(retry.seq).not.toBeNull();
    expect(await rowsOf(w.accountId)).toHaveLength(1);
    expect(await pollOf(w)).toEqual(before);
    const built = (await CALENDAR_BUILDERS.calendar_event(ctx(w.accountId).db, w.accountId, [w.eventId])).get(w.eventId);
    expect(built).toMatchObject({ myAnswer: "accepted", busy: true, hiddenOccurrences: [""] });
    expect(built?.removedOccurrences).toBeUndefined();
    expect(availabilityOf(built!, "busy-projection")).toEqual(availabilityOf(busy, "busy-projection"));
    await db.update(calEvents).set({ versionTag: '"v2"' }).where(eq(calEvents.id, w.eventId));
    const refreshed = (await CALENDAR_BUILDERS.calendar_event(ctx(w.accountId).db, w.accountId, [w.eventId])).get(w.eventId);
    expect(refreshed?.hiddenOccurrences).toEqual([""]);
    await db.update(calEvents).set({ uid: "replacement" }).where(eq(calEvents.id, w.eventId));
    const replacement = (await CALENDAR_BUILDERS.calendar_event(ctx(w.accountId).db, w.accountId, [w.eventId])).get(w.eventId);
    expect(replacement?.hiddenOccurrences).toBeUndefined();
  });

  it("binds Hide to the reviewed copies and keeps a changed day apart from its series", async () => {
    const w = await world();
    const organizer = ["organizer", "example.test"].join("@");
    await db.update(calConnections).set({ principal: ME }).where(eq(calConnections.id, w.connectionId));
    const { series, child } = await weeklyWithException(w, "google", { organizer, myAnswer: "accepted" });
    await db.insert(calAttendees).values([series, child].map(({ id }) => ({
      accountId: w.accountId, eventId: id, address: ME, role: "required", answer: "accepted",
    })));
    const c = ctx(w.accountId);
    const act = { kind: "calendar_event_delete", eventId: child.id, localOnly: true, hide: true, copy: { calendarId: w.calendarId, attendee: ME },
      scope: { kind: "occurrence", at: DEC_14 }, base: `${child.updatedAt.toISOString()}/${series.updatedAt.toISOString()}` };
    expect(await refusal(recordCalendarWrite(c, randomUUID(), { ...act, base: child.updatedAt.toISOString() }))).toBe("400 validation_failed");
    expect(await refusal(recordCalendarWrite(c, randomUUID(), { ...act, eventId: series.id, base: series.updatedAt.toISOString() }))).toBe("400 validation_failed");
    expect((await recordCalendarWrite(c, randomUUID(), { ...act, base: `${child.updatedAt.toISOString()}/2020-01-01T00:00:00.000Z` })).answer.write?.reason).toBe("version_stale");
    expect((await recordCalendarWrite(c, randomUUID(), act)).answer.write?.state).toBe("applied");
    let feed = await CALENDAR_BUILDERS.calendar_event(c.db, w.accountId, [series.id, child.id]);
    expect(feed.get(child.id)?.hiddenOccurrences).toBeUndefined();
    expect(feed.get(series.id)?.hiddenOccurrences).toEqual([DEC_14]);
    await db.update(calEvents).set({ versionTag: '"provider-refresh"', removedOccurrences: [""] })
      .where(eq(calEvents.id, series.id));
    expect((await recordCalendarWrite(c, randomUUID(), { ...act, eventId: series.id,
      base: series.updatedAt.toISOString(), scope: { kind: "record" },
    })).answer.write?.state).toBe("applied");
    feed = await CALENDAR_BUILDERS.calendar_event(c.db, w.accountId, [series.id, child.id]);
    expect(feed.get(series.id)).toMatchObject({ hiddenOccurrences: [""], removedOccurrences: [""], myAnswer: "accepted" });
    await db.update(calConnections).set({ principal: ["different", "example.test"].join("@") })
      .where(eq(calConnections.id, w.connectionId));
    feed = await CALENDAR_BUILDERS.calendar_event(c.db, w.accountId, [series.id, child.id]);
    expect(feed.get(series.id)?.hiddenOccurrences).toBeUndefined();
    expect(feed.get(child.id)?.hiddenOccurrences).toBeUndefined();
    expect(feed.get(series.id)?.removedOccurrences).toEqual([""]);
  });

  it("refuses a held Hide when the eligible mailbox changes without changing the event", async () => {
    const organizer = ["organizer", "example.test"].join("@");
    const other = ["other", "example.test"].join("@");
    const w = await world({ provider: "caldav", organizer, myAnswer: "accepted" });
    await db.update(mailboxes).set({ address: ME }).where(eq(mailboxes.accountId, w.accountId));
    await db.insert(calAttendees).values([ME, other].map((address) => ({
      accountId: w.accountId, eventId: w.eventId, address, role: "required", answer: "accepted",
    })));
    const c = ctx(w.accountId);
    const reviewed = (await CALENDAR_BUILDERS.calendar_event(c.db, w.accountId, [w.eventId])).get(w.eventId)!;
    expect(reviewed.hideAttendee === ME).toBe(true);
    await db.update(mailboxes).set({ address: other }).where(eq(mailboxes.accountId, w.accountId));
    const result = await refusal(recordCalendarWrite(c, randomUUID(), {
      kind: "calendar_event_delete", eventId: w.eventId, base: reviewed.updatedAt,
      scope: { kind: "record" }, localOnly: true, hide: true,
      copy: { calendarId: w.calendarId, attendee: reviewed.hideAttendee },
    }));
    expect(result).toBe("409 calendar_read_only");
    expect(await rowsOf(w.accountId)).toEqual([]);
  });

  it("refuses Hide for a different account, a shared copy and an unverified attendee", async () => {
    const owner = await world({ organizer: ["organizer", "example.test"].join("@"), myAnswer: "accepted" });
    const other = await world();
    const act = { kind: "calendar_event_delete", eventId: owner.eventId, base: owner.updatedAt,
      scope: { kind: "record" }, localOnly: true, hide: true, copy: { calendarId: owner.calendarId, attendee: ME } };
    await db.update(calConnections).set({ principal: ME }).where(eq(calConnections.id, owner.connectionId));
    expect(await refusal(recordCalendarWrite(ctx(other.accountId), randomUUID(), act))).toMatch(/^404 /);
    expect(await refusal(recordCalendarWrite(ctx(owner.accountId), randomUUID(), act))).toBe("409 calendar_read_only");
    await db.insert(calAttendees).values({ accountId: owner.accountId, eventId: owner.eventId, address: ME, role: "required", answer: "accepted" });
    for (const access of ["writer", "reader", "busy"]) {
      await db.update(calCalendars).set({ access }).where(eq(calCalendars.id, owner.calendarId));
      expect(await refusal(recordCalendarWrite(ctx(owner.accountId), randomUUID(), act))).toBe("409 calendar_read_only");
    }
    expect(await rowsOf(owner.accountId)).toEqual([]);
  });

  it("removes a declined invitation locally and leaves the provider's copy alone", async () => {
    const w = await world({ organizer: "organizer" + String.fromCharCode(64) + "example.test", myAnswer: "declined" });
    const act = { kind: "calendar_event_delete", eventId: w.eventId, base: w.updatedAt, scope: { kind: "record" }, localOnly: true };
    const before = await pollOf(w);
    expect((await recordCalendarWrite(ctx(w.accountId), randomUUID(), { ...act, base: "2020-01-01T00:00:00.000Z" })).answer.write?.reason).toBe("version_stale");
    expect((await recordCalendarWrite(ctx(w.accountId), randomUUID(), act)).answer.write?.state).toBe("applied");
    expect(await pollOf(w)).toEqual(before);
    expect(await eventRows(w.accountId)).toMatchObject([{ id: w.eventId, versionTag: '"v1"' }]);
    const built = (await CALENDAR_BUILDERS.calendar_event(ctx(w.accountId).db, w.accountId, [w.eventId])).get(w.eventId);
    expect(built).toMatchObject({ myAnswer: "declined", removedOccurrences: [""] });
  });

  it("answers an invitation, and the calendar off refuses everything", async () => {
    const r = await world({ organizer: "anna@example.test", myAnswer: "none" });
    const { answer } = await recordCalendarWrite(ctx(r.accountId), "ans", { kind: "calendar_event_answer", eventId: r.eventId, base: r.updatedAt, scope: { kind: "record" }, answer: "tentative" });
    expect(answer.write!.state).toBe("pending");
    await db.update(calSettings).set({ enabledAt: null }).where(eq(calSettings.accountId, r.accountId));
    expect(await refusal(recordCalendarWrite(ctx(r.accountId), "off", update(r, { title: "x" })))).toBe("409 calendar_off");
  });

  it("holds the bounds: every act past one is a refusal with its word, never a fault", async () => {
    const w = await world();
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ address: `p${i}@example.test`, name: null, role: "required" as const }));
    const bodies: [string, unknown][] = [
      ["101 invitees", create(w, { invitees: many(101) })],
      ["6 reminders", create(w, { alarms: [1, 2, 3, 4, 5, 6] })],
      ["a reminder five weeks ahead", create(w, { alarms: [50_400] })],
      ["U+0000 in a title", create(w, { title: "a\u0000b" })],
      ["half a pair in a place", create(w, { place: "\ud800x" })],
      ["a link that is no https", create(w, { callLink: "javascript:alert(1)" })],
      ["a link to plain http", create(w, { callLink: "http://example.test/call" })],
      ["an end before the start", create(w, { end: { kind: "zoned", value: "20261117T080000", zone: "Europe/Zurich" } })],
      ["a zone nobody knows", create(w, { start: { kind: "zoned", value: "20261117T090000", zone: "Mars/Olympus" }, end: { kind: "zoned", value: "20261117T100000", zone: "Mars/Olympus" } })],
      ["a repeat no rule", create(w, { repeat: "FREQ=SOMETIMES" })],
      ["an unknown key", { ...create(w), extra: 1 }],
      ["an unknown key in the event", { ...create(w), event: { ...FIELDS, colour: "red" } }],
      ["a body past its size", create(w, { notes: "x".repeat(CALENDAR_WRITE_LIMITS.payloadBytes) })],
      ["a day's change of one day", { ...update(w, { title: "x" }), scope: { kind: "occurrence", at: "1763456400000" } }],
    ];
    // Each under a key the door takes, so that what refuses it is the body alone.
    const got = await Promise.all(bodies.map(async ([name, body]) => [name, await refusal(recordCalendarWrite(ctx(w.accountId), `b-${name.length}-${name.slice(0, 8).replace(/[^\x21-\x7e]/g, "_")}`, body))]));
    for (const [name, word] of got) expect([name, word]).toEqual([name, expect.stringMatching(/^4\d\d (validation_failed|payload_too_large)$/)]);
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "k".repeat(CALENDAR_WRITE_LIMITS.keyChars + 1), create(w)))).toBe("400 idempotency_key_required");
    expect((await rowsOf(w.accountId)).length).toBe(0);
  });

  it.each(["event", "account"])("keeps unrelated refusals recoverable outside the pending %s limit", async (scope) => {
    const w = await world();
    const c = ctx(w.accountId);
    const first = await recordCalendarWrite(c, "title", update(w, { title: "Not saved" }));
    const id = first.answer.write!.id;
    await db.update(calWrites).set({ state: "refused", refusal: "field_unwritable", attempts: 1 }).where(eq(calWrites.id, id));
    const limit = scope === "event" ? CALENDAR_WRITE_LIMITS.openPerEvent : CALENDAR_WRITE_LIMITS.openPerAccount;
    await db.insert(calWrites).values(Array.from({ length: limit - 1 }, (_, i) => ({
      accountId: w.accountId, calendarId: w.calendarId, eventId: scope === "event" ? w.eventId : null,
      op: "update", state: "pending", idempotencyKey: `waiting-${i}`, payload: {},
    })));
    const saved = await recordCalendarWrite(c, "place", update(w, { place: "Hall" }, w.updatedAt, "title"));
    expect(saved.answer.write?.state).toBe("pending");
    expect(saved.answer.events[0]!.writes.find(mark => mark.id === id)?.state).toBe("refused");
    expect(await refusal(retryCalendarWrite(c, id))).toBe("409 calendar_writes_full");
    await dismissCalendarWrite(c, id);
    expect((await rowsOf(w.accountId)).some(row => row.id === id)).toBe(false);
    expect(await refusal(recordCalendarWrite(c, "extra", update(w, { place: "Elsewhere" })))).toBe("409 calendar_writes_full");
  });

  it("retries a refused chain only when every follower fits", async () => {
    const w = await world();
    const c = ctx(w.accountId);
    const first = await recordCalendarWrite(c, "first", update(w, { title: "First" }));
    const second = await recordCalendarWrite(c, "second", update(w, { place: "Hall" }, w.updatedAt, "first"));
    await db.update(calWrites).set({ state: "refused", refusal: "field_unwritable" }).where(eq(calWrites.id, first.answer.write!.id));
    await db.update(calWrites).set({ state: "refused", refusal: "earlier_refused" }).where(eq(calWrites.id, second.answer.write!.id));
    await db.insert(calWrites).values(Array.from({ length: CALENDAR_WRITE_LIMITS.openPerEvent - 1 }, (_, i) => ({
      accountId: w.accountId, calendarId: w.calendarId, eventId: w.eventId,
      op: "update", state: "pending", idempotencyKey: `waiting-${i}`, payload: {},
    })));
    expect(await refusal(retryCalendarWrite(c, first.answer.write!.id))).toBe("409 calendar_writes_full");
    expect((await rowsOf(w.accountId)).filter(row => row.state === "refused")).toHaveLength(2);
    await db.update(calWrites).set({ state: "applied" }).where(and(eq(calWrites.accountId, w.accountId), eq(calWrites.idempotencyKey, "waiting-0")));
    await retryCalendarWrite(c, first.answer.write!.id);
    expect((await rowsOf(w.accountId)).filter(row => row.state === "pending")).toHaveLength(CALENDAR_WRITE_LIMITS.openPerEvent);
  });

  it("keeps at most eight writes of one event waiting, and two hundred of an account", async () => {
    const w = await world();
    for (let i = 0; i < CALENDAR_WRITE_LIMITS.openPerEvent; i++) await recordCalendarWrite(ctx(w.accountId), `e-${i}`, update(w, { title: `t${i}` }));
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "e-over", update(w, { title: "over" })))).toBe("409 calendar_writes_full");
    const v = await world();
    const rows = Array.from({ length: CALENDAR_WRITE_LIMITS.openPerAccount }, (_, i) => ({
      accountId: v.accountId, calendarId: v.calendarId, eventId: null, op: "update", payload: {}, idempotencyKey: `seed-${i}`, state: i % 2 === 0 ? "pending" : "refused",
    }));
    await db.insert(calWrites).values(rows);
    // Refusals no longer consume the other half of the pending budget.
    const remaining = rows.filter(row => row.state === "refused").length;
    await db.insert(calWrites).values(rows.slice(0, remaining - 1).map((row, i) => ({
      ...row, idempotencyKey: `extra-${i}`, state: "pending",
    })));
    expect((await recordCalendarWrite(ctx(v.accountId), "last", create(v))).answer.write?.state).toBe("pending");
    expect(await refusal(recordCalendarWrite(ctx(v.accountId), "a-over", create(v)))).toBe("409 calendar_writes_full");
  });

  it("carries the marks oldest first in the record, and a record cut to fit keeps its marks without their acts", async () => {
    const w = await world();
    await recordCalendarWrite(ctx(w.accountId), "m1", update(w, { title: "One" }));
    await recordCalendarWrite(ctx(w.accountId), "m2", update(w, { place: "Two" }, w.updatedAt, "m1"));
    const built = (await CALENDAR_BUILDERS.calendar_event(db as never, w.accountId, [w.eventId])).get(w.eventId)!;
    expect(built.writes.map((m) => m.key)).toEqual(["m1", "m2"]);
    const heavy = cutToFit({ ...built, notes: "x".repeat(300 * 1024) });
    expect([heavy.cut, heavy.writes.map((m) => [m.key, m.act])]).toEqual([true, [["m1", null], ["m2", null]]]);
  });

  it("never sends again a change refused for the copy it was made on, nor what waited for it: 'keep mine' is a new act on the copy the store holds", async () => {
    const w = await world();
    const stale = new Date(Date.parse(w.updatedAt) - 60_000).toISOString();
    const head = await recordCalendarWrite(ctx(w.accountId), "k1", update(w, { title: "Mine" }, stale));
    const next = await recordCalendarWrite(ctx(w.accountId), "k2", update(w, { title: "Mine, later" }, stale, "k1"));
    const behind = await recordCalendarWrite(ctx(w.accountId), "k3", update(w, { place: "Studio 3" }, stale, "k2"));
    // A change the provider refused for its version is the same word, and the same answer.
    const v = await world();
    const sent = await recordCalendarWrite(ctx(v.accountId), "k4", update(v, { title: "Mine" }));
    await db.update(calWrites).set({ state: "refused", refusal: "version_stale", attempts: 1 }).where(eq(calWrites.id, sent.answer.write!.id));
    const got: string[] = [];
    for (const [a, id] of [[w, head], [w, next], [w, behind], [v, sent]] as const) got.push(await refusal(retryCalendarWrite(ctx(a.accountId), id.answer.write!.id)));
    expect(got).toEqual(Array(4).fill("409 calendar_write_left"));
    expect((await rowsOf(w.accountId)).map((r) => [r.key, r.state, r.refusal]))
      .toEqual([["k1", "refused", "version_stale"], ["k2", "refused", "earlier_refused"], ["k3", "refused", "earlier_refused"]]);
    // Keep mine: the change made again on the copy the store holds now, under a key of its own.
    const mine = await recordCalendarWrite(ctx(w.accountId), "k5", update(w, { title: "Mine" }));
    expect(mine.answer.write).toMatchObject({ state: "pending", reason: null });
  });

  it("never sends alone a write refused only because the one it waited for was, while that one stays refused: it goes again with it", async () => {
    const w = await world();
    const head = await recordCalendarWrite(ctx(w.accountId), "f1", update(w, { title: "Mine, first" }));
    // The provider kept refusing the first until its last attempt (the drain's own words).
    await db.update(calWrites).set({ state: "refused", refusal: "unavailable", attempts: 8 }).where(eq(calWrites.id, head.answer.write!.id));
    // Someone else changes the event, and a reading stores their copy; the device, still on the first copy, presses again after its first act.
    await db.update(calEvents).set({ versionTag: '"v2"', title: "Theirs", updatedAt: new Date(Date.parse(w.updatedAt) + 60_000) }).where(eq(calEvents.id, w.eventId));
    const follower = await recordCalendarWrite(ctx(w.accountId), "f2", update(w, { title: "Mine, second" }, w.updatedAt, "f1"));
    expect(follower.answer.write).toMatchObject({ state: "refused", reason: "earlier_refused" });
    // Alone it would be sent on the copy the store holds now, which its device never held: refused, and nothing is owed.
    expect(await refusal(retryCalendarWrite(ctx(w.accountId), follower.answer.write!.id))).toBe("409 calendar_write_left");
    expect((await rowsOf(w.accountId)).map((r) => [r.key, r.state, r.refusal])).toEqual([["f1", "refused", "unavailable"], ["f2", "refused", "earlier_refused"]]);
    // With the one it waited for, both are owed again, the second behind the first.
    expect((await retryCalendarWrite(ctx(w.accountId), head.answer.write!.id)).answer.write).toMatchObject({ state: "pending" });
    expect((await rowsOf(w.accountId)).map((r) => [r.key, r.state])).toEqual([["f1", "pending"], ["f2", "pending"]]);
  });

  it("marks an Outlook reply awaiting confirmation on the event after dispatch", async () => {
    const w = await world({ provider: "microsoft", organizer: ORGANIZER, myAnswer: "none" });
    await db.update(calConnections).set({ principal: ME }).where(eq(calConnections.id, w.connectionId));
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: ME, role: "required", answer: "none" });
    const act: CalendarEventAct = {
      kind: "calendar_event_answer", eventId: w.eventId, base: w.updatedAt, answer: "accepted", scope: { kind: "record" },
    };
    const c = ctx(w.accountId);
    const first = (await recordCalendarWrite(c, "first", act)).answer.write!;
    const marks = async () => (await CALENDAR_BUILDERS.calendar_event(c.db, w.accountId, [w.eventId])).get(w.eventId)?.writes;
    expect((await marks())?.[0]).not.toHaveProperty("replyUnconfirmed");
    await db.update(calWrites).set({
      attempts: 1,
      payload: { ...writePayloadOf(act, null, null), answerDispatch: { phase: "sending", id: "evt-1", source: "evt-1" } },
    }).where(eq(calWrites.id, first.id));
    expect(await marks()).toMatchObject([{ state: "pending", replyUnconfirmed: true }]);
    await db.update(calWrites).set({ state: "refused", refusal: "answer_unconfirmed" }).where(eq(calWrites.id, first.id));
    expect(await marks()).toMatchObject([{ state: "refused", replyUnconfirmed: true }]);
  });

  it("records an explicit Outlook resend for the exact replacement occurrence", async () => {
    const w = await world({ provider: "microsoft", organizer: ORGANIZER, myAnswer: "none" });
    await db.update(calConnections).set({ principal: ME }).where(eq(calConnections.id, w.connectionId));
    await db.update(calEvents).set({ repeatRule: "FREQ=WEEKLY;COUNT=3" }).where(eq(calEvents.id, w.eventId));
    const at = String(Date.UTC(2026, 10, 25, 9));
    const act: CalendarEventAct = {
      kind: "calendar_event_answer", eventId: w.eventId, base: w.updatedAt, answer: "accepted", scope: { kind: "occurrence", at },
      copy: { calendarId: w.calendarId, attendee: ME },
    };
    const c = ctx(w.accountId);
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: ME, role: "required", answer: "none" });
    const first = (await recordCalendarWrite(c, "first", act)).answer.write!;
    await db.update(calWrites).set({
      attempts: 1, state: "refused", refusal: "answer_unconfirmed",
      payload: {
        ...writePayloadOf(act, null, null), answerDispatch: { phase: "sending", id: "original-day", source: "evt-1" }, answerSyncChecks: 1,
      },
    }).where(eq(calWrites.id, first.id));
    const [day] = await db.insert(calEvents).values({
      accountId: w.accountId, calendarId: w.calendarId, providerId: "replacement-day", versionTag: '"day-v2"', uid: "uid-1",
      recurrenceId: at, occurrenceAt: new Date(Number(at)), title: "Workshop", organizer: ORGANIZER, myAnswer: "none",
      startKind: "instant", startLocal: "20261125T090000Z", endKind: "instant", endLocal: "20261125T100000Z",
      startsAt: new Date("2026-11-25T09:00:00Z"), endsAt: new Date("2026-11-25T10:00:00Z"),
    }).returning({ id: calEvents.id, updatedAt: calEvents.updatedAt });
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: day!.id, address: ME, role: "required", answer: "none" });
    const resent = await retryCalendarWrite(c, first.id, "explicit");
    expect(resent.answer.write).toMatchObject({ key: "explicit", state: "pending" });
    expect((await rowsOf(w.accountId)).find((row) => row.key === "explicit")).toMatchObject({
      eventId: w.eventId,
      payload: {
        act: { eventId: day!.id, base: `${day!.updatedAt.toISOString()}/${w.updatedAt}`, answer: "accepted", scope: { kind: "occurrence", at } },
        exception: { id: day!.id, providerId: "replacement-day", version: '"day-v2"', occurrence: at },
        answerDispatch: { phase: "ready" },
      },
    });
    const resentId = resent.answer.write!.id;
    await db.update(calWrites).set({ state: "refused", refusal: "answer_changed" }).where(eq(calWrites.id, resentId));
    expect(await refusal(retryCalendarWrite(c, resentId))).toBe("409 calendar_write_left");
    expect(await refusal(retryCalendarWrite(c, resentId, "resend-changed"))).toBe("409 calendar_write_left");
    expect((await rowsOf(w.accountId)).map(({ key }) => key)).toEqual(["first", "explicit"]);
  });

  it("refuses an occurrence answer on the series row when that day has its own copy", async () => {
    const w = await world({ organizer: ORGANIZER, myAnswer: "none" });
    const { at } = await changedInvitation(w);
    const act: CalendarEventAct = {
      kind: "calendar_event_answer", eventId: w.eventId, base: w.updatedAt, answer: "accepted", scope: { kind: "occurrence", at },
    };
    expect(await refusal(recordCalendarWrite(ctx(w.accountId), "series-day", act))).toBe("409 calendar_read_only");
    expect(await rowsOf(w.accountId)).toEqual([]);
  });

  it("refuses a stale exception answer after the child copy changes", async () => {
    const w = await world({ organizer: ORGANIZER, myAnswer: "none" });
    const { at, day, master } = await changedInvitation(w);
    const base = `${day.updatedAt.toISOString()}/${master.updatedAt.toISOString()}`;
    await db.update(calEvents).set({ updatedAt: new Date(day.updatedAt.getTime() + 1_000) }).where(eq(calEvents.id, day.id));
    const act: CalendarEventAct = {
      kind: "calendar_event_answer", eventId: day.id, base, answer: "accepted", scope: { kind: "occurrence", at },
    };
    const answer = (await recordCalendarWrite(ctx(w.accountId), "stale-child", act)).answer.write!;
    expect(answer).toMatchObject({ state: "refused", reason: "version_stale" });
  });

  it("records a reviewed exception answer on the Google path", async () => {
    const provider = "google" as const;
    const w = await world({ provider, organizer: ORGANIZER, myAnswer: "none" });
    const { at, day, master } = await changedInvitation(w);
    const act: CalendarEventAct = {
      kind: "calendar_event_answer", eventId: day.id, base: `${day.updatedAt.toISOString()}/${master.updatedAt.toISOString()}`,
      answer: "accepted", scope: { kind: "occurrence", at },
    };
    const answer = (await recordCalendarWrite(ctx(w.accountId), "google-child", act)).answer.write!;
    expect(answer).toMatchObject({ state: "pending", reason: null });
    expect((await rowsOf(w.accountId)).find((row) => row.key === "google-child")?.payload).toMatchObject({
      act: { eventId: day.id, scope: { kind: "occurrence", at } },
      exception: { id: day.id, providerId: "changed", occurrence: at },
    });
  });

  it("records a changed Outlook choice on the current event after the old reply goes unconfirmed", async () => {
    const w = await world({ provider: "microsoft", organizer: ORGANIZER, myAnswer: "none" });
    await db.update(calConnections).set({ principal: ME }).where(eq(calConnections.id, w.connectionId));
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: ME, role: "required", answer: "none" });
    const act: CalendarEventAct = {
      kind: "calendar_event_answer", eventId: w.eventId, base: w.updatedAt, answer: "accepted", scope: { kind: "record" },
    };
    const c = ctx(w.accountId);
    const first = (await recordCalendarWrite(c, "first", act)).answer.write!;
    await db.update(calWrites).set({
      attempts: 1, state: "refused", refusal: "answer_unconfirmed",
      payload: {
        ...writePayloadOf(act, null, null), answerDispatch: { phase: "sending", id: "evt-1", source: "evt-1" }, answerSyncChecks: 1,
      },
    }).where(eq(calWrites.id, first.id));
    const next = await recordCalendarWrite(c, "next", { ...act, after: "first", answer: "tentative" });
    expect(next.answer.write).toMatchObject({ key: "next", state: "pending", reason: null });
    expect((await rowsOf(w.accountId)).find((row) => row.key === "next")?.payload).toMatchObject({ after: null });
  });

  it.each([["pending", "record"], ["refused", "occurrence"]] as const)(
    "reconciles an identical Outlook answer with a fresh key (%s dispatch, %s scope)",
    async (state, scope) => {
      const w = await world({ provider: "microsoft", organizer: ORGANIZER, myAnswer: "none" });
      await db.update(calConnections).set({ principal: ME }).where(eq(calConnections.id, w.connectionId));
      await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: ME, role: "required", answer: "none" });
      await db.update(calEvents).set({ repeatRule: "FREQ=WEEKLY;COUNT=3" }).where(eq(calEvents.id, w.eventId));
      const act: CalendarEventAct = {
        kind: "calendar_event_answer", eventId: w.eventId, base: w.updatedAt, answer: "accepted",
        scope: scope === "record" ? { kind: "record" } : { kind: "occurrence", at: String(Date.UTC(2026, 10, 25, 9)) },
        copy: { calendarId: w.calendarId, attendee: ME },
      };
      const first = (await recordCalendarWrite(ctx(w.accountId), "first", act)).answer.write!;
      const dispatch = { phase: "sending", id: scope === "record" ? "evt-1" : "day-1", source: "evt-1" };
      await db.update(calWrites).set({
        state, attempts: 1, refusal: state === "refused" ? "answer_unconfirmed" : null,
        payload: { ...writePayloadOf(act, null, null), answerDispatch: dispatch },
      }).where(eq(calWrites.id, first.id));
      const newBase = new Date(Date.parse(w.updatedAt) + 1000);
      await db.update(calEvents).set({ updatedAt: newBase }).where(eq(calEvents.id, w.eventId));
      const again = { ...act, base: newBase.toISOString() };
      const second = (await recordCalendarWrite(ctx(w.accountId), "second", again)).answer.write!;
      expect(second).toMatchObject({ id: first.id, key: "second", state: "pending" });
      const owed = (await rowsOf(w.accountId)).filter((row) => row.state === "pending");
      expect(owed.map(({ id }) => id)).toEqual([first.id]);
      expect(owed[0]?.payload).toMatchObject({ answerDispatch: dispatch });

      const otherChoice = { ...act, after: "second", answer: "tentative" as const };
      expect(await refusal(recordCalendarWrite(ctx(w.accountId), "second", otherChoice))).toBe("409 idempotency_replay");
      const distinct = (await recordCalendarWrite(ctx(w.accountId), "third", otherChoice)).answer.write!;
      expect(distinct).toMatchObject({ state: "pending" });
      expect(distinct.id).not.toBe(first.id);
      expect((await rowsOf(w.accountId)).find((row) => row.id === distinct.id)?.payload).toMatchObject({ after: first.id });

      await db.update(calWrites).set({ state: "applied", payload: {} }).where(eq(calWrites.id, first.id));
      expect((await recordCalendarWrite(ctx(w.accountId), "second", again)).answer.write)
        .toMatchObject({ id: first.id, state: "applied" });

      if (scope === "occurrence") {
        const whole = (await recordCalendarWrite(ctx(w.accountId), "whole", { ...again, scope: { kind: "record" } })).answer.write!;
        expect(whole.state).toBe("pending");
        expect(whole.id).not.toBe(first.id);
      }
    },
  );

  it.each(["recorded", "legacy"] as const)("finds a %s Outlook dispatch behind an unsent choice and keeps its refusal after dismissal", async (kind) => {
    const w = await world({ provider: "microsoft", organizer: ORGANIZER, myAnswer: "none" });
    await db.update(calConnections).set({ principal: ME }).where(eq(calConnections.id, w.connectionId));
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: ME, role: "required", answer: "none" });
    const act: CalendarEventAct = {
      kind: "calendar_event_answer", eventId: w.eventId, base: w.updatedAt, answer: "accepted", scope: { kind: "record" },
    };
    const original = (await recordCalendarWrite(ctx(w.accountId), "original", act)).answer.write!;
    const refusalWord = kind === "legacy" ? "unavailable" : "answer_unconfirmed";
    await db.update(calWrites).set({
      state: "refused", attempts: 8, refusal: refusalWord,
      createdAt: sql`now() - interval '4 days'`,
      payload: {
        ...writePayloadOf(act, null, null),
        ...(kind === "recorded" && { answerDispatch: { phase: "sending", id: "evt-1", source: "evt-1" } }),
      },
    }).where(eq(calWrites.id, original.id));
    const other = (await recordCalendarWrite(ctx(w.accountId), "unsent", { ...act, after: "original", answer: "tentative" })).answer.write!;
    expect(other).toMatchObject({ state: "refused", reason: "earlier_refused" });
    const repeated = (await recordCalendarWrite(ctx(w.accountId), "repeat", act)).answer.write!;
    expect(repeated).toMatchObject({ id: original.id, state: "pending" });
    await db.update(calWrites).set({ state: "refused", attempts: 8, refusal: refusalWord }).where(eq(calWrites.id, original.id));
    await dismissCalendarWrite(ctx(w.accountId), original.id);
    for (const key of ["original", "repeat"]) {
      expect((await recordCalendarWrite(ctx(w.accountId), key, act)).answer.write)
        .toMatchObject({ id: original.id, key, state: "refused", reason: "answer_unconfirmed" });
    }
  });

  it("starts a fresh answer after a newer Outlook choice was confirmed", async () => {
    const w = await world({ provider: "microsoft", organizer: ORGANIZER, myAnswer: "none" });
    await db.update(calConnections).set({ principal: ME }).where(eq(calConnections.id, w.connectionId));
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: ME, role: "required", answer: "none" });
    const act: CalendarEventAct = {
      kind: "calendar_event_answer", eventId: w.eventId, base: w.updatedAt, answer: "accepted", scope: { kind: "record" },
    };
    const original = (await recordCalendarWrite(ctx(w.accountId), "original", act)).answer.write!;
    await db.update(calWrites).set({
      state: "refused", attempts: 8, refusal: "answer_unconfirmed",
      createdAt: sql`now() - interval '1 minute'`,
      payload: { ...writePayloadOf(act, null, null), answerDispatch: { phase: "sending", id: "evt-1", source: "evt-1" } },
    }).where(eq(calWrites.id, original.id));
    await dismissCalendarWrite(ctx(w.accountId), original.id);
    const maybe = { ...act, answer: "tentative" as const };
    const confirmed = (await recordCalendarWrite(ctx(w.accountId), "maybe", maybe)).answer.write!;
    await db.update(calWrites).set({ state: "applied", payload: appliedPayloadOf(maybe) }).where(eq(calWrites.id, confirmed.id));
    await db.update(calEvents).set({ myAnswer: "tentative" }).where(eq(calEvents.id, w.eventId));
    const fresh = (await recordCalendarWrite(ctx(w.accountId), "new-yes", act)).answer.write!;
    expect(fresh.state).toBe("pending");
    expect(fresh.id).not.toBe(original.id);
    expect((await recordCalendarWrite(ctx(w.accountId), "original", act)).answer.write)
      .toMatchObject({ id: original.id, state: "refused", reason: "answer_unconfirmed" });
  });

  it.each(["sending", "accepted", "old write"] as const)("checks an uncertain Outlook reply after Try again (%s)", async (phase) => {
    const w = await world({ provider: "microsoft" });
    const act: CalendarEventAct = {
      kind: "calendar_event_answer", eventId: w.eventId, base: w.updatedAt, scope: { kind: "record" }, answer: "accepted",
    };
    const payload = {
      ...writePayloadOf(act, null, null),
      ...(phase !== "old write" && { answerDispatch: { phase, id: "evt-1", source: "evt-1" } }),
    };
    const [row] = await db.insert(calWrites).values({
      accountId: w.accountId, calendarId: w.calendarId, eventId: w.eventId, op: "answer", payload,
      idempotencyKey: "reply", state: "refused", refusal: "answer_unconfirmed", attempts: 8,
    }).returning({ id: calWrites.id });
    expect((await retryCalendarWrite(ctx(w.accountId), row!.id)).answer.write).toMatchObject({ state: "pending", reason: null });
    const [retried] = await db.select({ payload: calWrites.payload, attempts: calWrites.attempts }).from(calWrites).where(eq(calWrites.id, row!.id));
    expect(retried).toEqual({ payload, attempts: phase === "old write" ? 1 : 0 });
  });

  it("only queues one fresh Outlook reply for an explicit resend of the current choice", async () => {
    const w = await world({ provider: "microsoft", organizer: ORGANIZER, myAnswer: "none" });
    await db.update(calConnections).set({ principal: ME }).where(eq(calConnections.id, w.connectionId));
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: ME, role: "required", answer: "none" });
    const act: CalendarEventAct = {
      kind: "calendar_event_answer", eventId: w.eventId, base: w.updatedAt, answer: "accepted", scope: { kind: "record" },
      copy: { calendarId: w.calendarId, attendee: ME },
    };
    const context = ctx(w.accountId);
    const first = (await recordCalendarWrite(context, "first-reply", act)).answer.write!;
    const unconfirmed = async (id: string, intent = act) => db.update(calWrites).set({
      state: "refused", refusal: "answer_unconfirmed", attempts: 1,
      payload: { ...writePayloadOf(intent, null, null), answerDispatch: { phase: "sending", id: "evt-1", source: "evt-1" } },
    }).where(eq(calWrites.id, id));
    await unconfirmed(first.id);
    const nextBase = new Date(Date.parse(w.updatedAt) + 1000);
    await db.update(calEvents).set({ updatedAt: nextBase, versionTag: "second-version" }).where(eq(calEvents.id, w.eventId));

    const [a, b] = await Promise.all([
      retryCalendarWrite(context, first.id, "resend"), retryCalendarWrite(context, first.id, "resend"),
    ]);
    const second = a.answer.write!;
    expect(second).toMatchObject({ key: "resend", state: "pending", reason: null });
    expect(second.id).not.toBe(first.id);
    expect(b.answer.write).toEqual(second);
    expect(await refusal(retryCalendarWrite(context, first.id, "double-press"))).toBe("409 calendar_write_left");
    expect(await refusal(retryCalendarWrite(ctx((await world()).accountId), first.id, "resend"))).toBe("404 not_found");

    const [queued] = await db.select().from(calWrites).where(eq(calWrites.id, second.id));
    expect(queued).toMatchObject({ baseVersionTag: "second-version", attempts: 0,
      payload: { act: { ...act, base: nextBase.toISOString() }, answerDispatch: { phase: "ready" }, resendsReply: true } });
    expect((await recordCalendarWrite(context, "first-reply", act)).answer.write)
      .toMatchObject({ id: second.id, key: "first-reply", state: "pending" });
    // Graph can change the event between queueing the second press and reading its version.
    // That press did not reach the organizer, but the first one might have.
    await db.update(calWrites).set({ state: "refused", refusal: "version_stale" }).where(eq(calWrites.id, second.id));
    const failed = (await retryCalendarWrite(context, first.id, "resend")).answer;
    expect(failed.write).toMatchObject({ id: second.id, state: "refused", reason: "version_stale" });
    expect(failed.events[0]?.writes).toMatchObject([{ id: second.id, state: "refused", reason: "answer_unconfirmed", replyUnconfirmed: true }]);
    expect(await refusal(retryCalendarWrite(context, second.id))).toBe("409 calendar_write_left");
    const repeated = (await recordCalendarWrite(context, "repeat-choice", { ...act, base: nextBase.toISOString() })).answer.write!;
    expect(repeated).toMatchObject({ id: second.id, state: "refused", reason: "answer_unconfirmed" });
    expect((await recordCalendarWrite(context, "repeat-choice", { ...act, base: nextBase.toISOString() })).answer.write).toEqual(repeated);
    const third = (await retryCalendarWrite(context, second.id, "ask-again")).answer.write!;
    expect(third.id).not.toBe(second.id);
    expect((await recordCalendarWrite(context, "first-reply", act)).answer.write)
      .toMatchObject({ id: third.id, key: "first-reply", state: "pending" });
    expect((await retryCalendarWrite(context, first.id, "resend")).answer.write)
      .toMatchObject({ id: second.id, state: "refused", reason: "answer_unconfirmed" });
    expect(await refusal(retryCalendarWrite(context, first.id, "stale-press"))).toBe("409 calendar_write_left");
    expect((await rowsOf(w.accountId)).filter(({ key }) => key !== "repeat-choice").map(({ key, state }) => ({ key, state }))).toEqual([
      { key: "first-reply", state: "applied" }, { key: "resend", state: "applied" }, { key: "ask-again", state: "pending" },
    ]);
    await dismissCalendarWrite(context, third.id);
    await db.delete(calWrites).where(eq(calWrites.id, third.id));
    expect((await recordCalendarWrite(context, "first-reply", act)).answer.write)
      .toMatchObject({ id: second.id, key: "first-reply", state: "refused", reason: "answer_unconfirmed" });
    expect((await recordCalendarWrite(context, "new-choice", { ...act, answer: "tentative", base: nextBase.toISOString(), after: "first-reply" })).answer.write)
      .toMatchObject({ state: "pending", reason: null });
  });

  it("replaces an unconfirmed Outlook reply when its event and account are at the queue limits", async () => {
    const w = await world({ provider: "microsoft", organizer: ORGANIZER, myAnswer: "none" });
    await db.update(calConnections).set({ principal: ME }).where(eq(calConnections.id, w.connectionId));
    await db.insert(calAttendees).values({ accountId: w.accountId, eventId: w.eventId, address: ME, role: "required", answer: "none" });
    const act: CalendarEventAct = {
      kind: "calendar_event_answer", eventId: w.eventId, base: w.updatedAt, answer: "accepted", scope: { kind: "record" },
    };
    const [first] = await db.insert(calWrites).values({
      accountId: w.accountId, calendarId: w.calendarId, eventId: w.eventId, op: "answer", idempotencyKey: "original",
      state: "refused", refusal: "answer_unconfirmed", attempts: 1,
      payload: { ...writePayloadOf(act, null, null), answerDispatch: { phase: "sending", id: "evt-1", source: "evt-1" } },
    }).returning({ id: calWrites.id });
    await db.insert(calWrites).values(Array.from({ length: CALENDAR_WRITE_LIMITS.openPerAccount - 1 }, (_, i) => ({
      accountId: w.accountId, calendarId: w.calendarId, eventId: i < CALENDAR_WRITE_LIMITS.openPerEvent - 1 ? w.eventId : null,
      op: "update", payload: {}, idempotencyKey: `seed-${i}`, state: "refused",
    })));
    const { answer } = await retryCalendarWrite(ctx(w.accountId), first!.id, "resend-at-capacity");
    expect(answer.write).toMatchObject({ key: "resend-at-capacity", state: "pending" });
    const open = (await rowsOf(w.accountId)).filter(({ state }) => state !== "applied");
    expect(open).toHaveLength(CALENDAR_WRITE_LIMITS.openPerAccount);
    expect(open.filter(({ eventId }) => eventId === w.eventId)).toHaveLength(CALENDAR_WRITE_LIMITS.openPerEvent);
  });

  it("keeps a superseded Outlook reply closed when an old device asks for a retry", async () => {
    const w = await world({ provider: "microsoft" });
    const [old] = await db.insert(calWrites).values({
      accountId: w.accountId, calendarId: w.calendarId, eventId: w.eventId, op: "answer", idempotencyKey: "old-reply",
      state: "refused", refusal: "answer_unconfirmed", attempts: 1, payload: { replySuperseded: true },
    }).returning({ id: calWrites.id });
    expect(await refusal(retryCalendarWrite(ctx(w.accountId), old!.id))).toBe("409 calendar_write_left");
    expect((await rowsOf(w.accountId))[0]).toMatchObject({ state: "refused", refusal: "answer_unconfirmed" });
  });

  it("puts a refused write and those refused with it back, and lets a refused or untried one go", async () => {
    const w = await world();
    const head = await recordCalendarWrite(ctx(w.accountId), "r1", update(w, { title: "One" }));
    await recordCalendarWrite(ctx(w.accountId), "r2", update(w, { title: "Next" }, w.updatedAt, "r1"));
    // The provider kept refusing the first until its last attempt, and the second was refused with it (the drain's words).
    await db.update(calWrites).set({ state: "refused", refusal: "unavailable", attempts: 8 }).where(eq(calWrites.id, head.answer.write!.id));
    await db.update(calWrites).set({ state: "refused", refusal: "earlier_refused" }).where(and(eq(calWrites.accountId, w.accountId), eq(calWrites.idempotencyKey, "r2")));
    const again = await retryCalendarWrite(ctx(w.accountId), head.answer.write!.id);
    expect(again.answer.write).toMatchObject({ state: "pending", reason: null });
    expect((await rowsOf(w.accountId)).map((r) => [r.key, r.state, r.refusal])).toEqual([["r1", "pending", null], ["r2", "pending", null]]);

    // Under way: tried once, not let go.
    await db.update(calWrites).set({ attempts: 1 }).where(eq(calWrites.idempotencyKey, "r1"));
    expect(await refusal(dismissCalendarWrite(ctx(w.accountId), head.answer.write!.id))).toBe("409 calendar_write_left");
    await db.update(calWrites).set({ attempts: 0 }).where(eq(calWrites.idempotencyKey, "r1"));
    const gone = await dismissCalendarWrite(ctx(w.accountId), head.answer.write!.id);
    expect([gone.answer.write, gone.answer.events[0]!.writes]).toEqual([null, []]);
    expect(await rowsOf(w.accountId)).toEqual([]);

    const made = await recordCalendarWrite(ctx(w.accountId), "r3", create(w));
    await dismissCalendarWrite(ctx(w.accountId), made.answer.write!.id);
    expect((await eventRows(w.accountId)).map((e) => e.title)).toEqual(["Kiln check"]);
    const deletes = await db.select({ id: changeLog.entityId }).from(changeLog)
      .where(and(eq(changeLog.accountId, w.accountId), eq(changeLog.op, "delete")));
    expect(deletes.map((d) => d.id)).toEqual([made.answer.events[0]!.id]);
    expect(await refusal(retryCalendarWrite(ctx((await world()).accountId), made.answer.write!.id))).toBe("404 not_found");
  });

  it("checks an act without a database: one spelling of the repeat and the invitees", () => {
    const w = { calendarId: randomUUID() } as World;
    const act = checkedAct(create(w, { repeat: "freq=weekly;byday=tu,th", invitees: [{ address: " Anna@Example.TEST ", name: "", role: "required" }] }));
    expect(act.kind === "calendar_event_create" && [act.event.repeat, act.event.invitees]).toEqual([
      "FREQ=WEEKLY;BYDAY=TU,TH", [{ address: "anna@example.test", name: null, role: "required" }],
    ]);
  });
});
