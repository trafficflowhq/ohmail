import { matrix, providerPress } from "../packages/cal-providers/test/support/capability-press.js";
import { bench } from "../packages/cal-providers/test/support/recurrence-corpus.js";
import { reviewedEventAct } from "../packages/app/src/calendar/event-action-act.js";
import { guestUpdate } from "../packages/app/src/calendar/guest-update.js";
import { wall, zoned } from "@ohmail/cal-core";
import { calendarOffers, removableEvent } from "../packages/app/src/calendar/editable-event.js";
import { capabilityFeed, calendarFeedFor } from "../packages/services/src/calendar/port.js";

import { randomUUID } from "node:crypto";
import { intlZones, parseRRule } from "@ohmail/cal-core";
import { dbFor } from "../packages/services/src/context.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asc, eq, sql } from "../packages/organizer/test/_calendar-world.js";
import {
  accounts,
  calAlarms,
  calAttendees,
  calCalendars,
  calConnections,
  calEvents,
  calSettings,
  calWrites,
} from "@trafficflow/db";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import type { CalendarEventAct, CalendarEventFields } from "@ohmail/wire";
import { calendarFeed, recordCalendarWrite as record } from "@trafficflow/services/calendar";
import type { ServiceContext } from "../packages/services/src/index.js";
const DAV_URL = "https://dav.example.test/";
const ME = ["coach", "example.invalid"].join("@");
const PG_UP = await realPgAvailable();
let owned: OwnedDb;
let db: OwnedDb["db"];

const ctx = (accountId: string): ServiceContext => ({
  db: dbFor(db, accountId),
  accountId,
  userId: null,
  now: () => new Date(),
  requestId: `cw-${randomUUID().slice(0, 8)}`,
});

const FIELDS: CalendarEventFields = {
  title: "Glaze firing",
  start: { kind: "zoned", value: ["20261117", "090000"].join("T"), zone: "Europe/Zurich" },
  end: { kind: "zoned", value: ["20261117", "100000"].join("T"), zone: "Europe/Zurich" },
  notes: null,
  place: "Studio 2",
  callLink: null,
  busy: true,
  private: false,
  repeat: null,
  invitees: [],
  alarms: [15],
};

interface World {
  readonly accountId: string;
  readonly connectionId: string;
  readonly calendarId: string;
  readonly eventId: string;
  readonly updatedAt: string;
}

/** An account with its calendar on, one Google connection, one calendar it owns, and one event the provider holds. */
async function world(
  o: {
    provider?: string;
    access?: string;
    status?: string;
    organizer?: string | null;
    myAnswer?: string | null;
  } = {},
): Promise<World> {
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `cw-${accountId.slice(0, 8)}` });
  await db.insert(calSettings).values({ accountId, enabledAt: new Date() });

  const [conn] = await db
    .insert(calConnections)
    .values({
      accountId,
      provider: o.provider ?? "google",
      label: "",
      status: o.status ?? "active",
      nextPollAt: sql`clock_timestamp() + interval '1 hour'`,
      serverUrl: o.provider === "caldav" ? DAV_URL : null,
    })
    .returning({ id: calConnections.id });
  const [cal] = await db
    .insert(calCalendars)
    .values({
      accountId,
      connectionId: conn!.id,
      providerId: `cal-${accountId.slice(0, 6)}`,
      name: "Studio",
      access: o.access ?? "owner",
    })
    .returning({ id: calCalendars.id });
  const [ev] = await db
    .insert(calEvents)
    .values({
      accountId,
      calendarId: cal!.id,
      providerId: "evt-1",
      versionTag: '"v1"',
      uid: "uid-1",
      title: "Kiln check",
      startKind: "instant",
      startLocal: ["20261118", "090000Z"].join("T"),
      endKind: "instant",
      endLocal: ["20261118", "100000Z"].join("T"),
      startsAt: new Date(["2026-11-18", "09:00:00Z"].join("T")),
      endsAt: new Date(["2026-11-18", "10:00:00Z"].join("T")),
      portableCopy: true,
      organizer: o.organizer ?? null,
      myAnswer: o.myAnswer ?? null,
    })
    .returning({ id: calEvents.id, updatedAt: calEvents.updatedAt });
  return {
    accountId,
    connectionId: conn!.id,
    calendarId: cal!.id,
    eventId: ev!.id,
    updatedAt: ev!.updatedAt.toISOString(),
  };
}

const create = (
  w: World,
  over: Partial<CalendarEventFields> = {},
  eventId: string = randomUUID(),
): CalendarEventAct => ({
  kind: "calendar_event_create",
  eventId,
  calendarId: w.calendarId,
  event: { ...FIELDS, ...over },
});
const update = (
  w: World,
  change: Partial<CalendarEventFields>,
  base = w.updatedAt,
  after?: string,
): CalendarEventAct => ({
  kind: "calendar_event_update",
  eventId: w.eventId,
  base,
  ...(after === undefined ? {} : { after }),
  scope: { kind: "record" },
  change,
});

const rowsOf = (accountId: string) =>
  db
    .select({
      id: calWrites.id,
      key: calWrites.idempotencyKey,
      op: calWrites.op,
      state: calWrites.state,
      refusal: calWrites.refusal,
      base: calWrites.baseVersionTag,
      eventId: calWrites.eventId,
      payload: calWrites.payload,
    })
    .from(calWrites)
    .where(eq(calWrites.accountId, accountId))
    .orderBy(asc(calWrites.createdAt), asc(calWrites.idempotencyKey));

describe.skipIf(!PG_UP)("calendar limits from card to provider", () => {
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    owned = makeOwnedDb(PG_TEST_URL);
    db = owned.db;
  }, 120_000);
  afterAll(async () => {
    await owned?.close();
  });
  const floatingTimes = {
    start: { kind: "floating", value: ["20261118", "093000"].join("T") },
    end: { kind: "floating", value: ["20261118", "103000"].join("T") },
  } as const;
  it("gives both API switches the same floating-time refusal on the same press", async () => {
    const w = await world({ provider: "microsoft" });
    const act = update(w, floatingTimes);
    for (const options of [{ fixes: true }, { capabilities: true }, { fixes: true, capabilities: true }]) {
      await expect(record(ctx(w.accountId), "same-edit", act, options)).rejects.toMatchObject({
        details: { reason: "field_unwritable" },
      });
    }
    expect(await rowsOf(w.accountId)).toEqual([]);
  });
  it.each(matrix)("matches the editor, write door and writer for $place $word", async (cell) => {
    const { provider, place, word, offered } = cell;
    const reason =
      word === "guests_on_series"
        ? "repeat_unsupported"
        : word === "guests"
          ? "invitees_unsupported"
          : "field_unwritable";
    const w = await world({ provider, status: "failing" });
    const host = ["host", "example.invalid"].join("@");
    const guest = ["guest", "example.invalid"].join("@");
    await db
      .update(calConnections)
      .set({
        principal: host,
        organizerAddresses: [host],
        ...(place === "icloud" && { serverUrl: "https://caldav.icloud.com/" }),
      })
      .where(eq(calConnections.id, w.connectionId));
    await db
      .update(calCalendars)
      .set({ autoSchedule: place === "icloud" })
      .where(eq(calCalendars.id, w.calendarId));
    const c = ctx(w.accountId);
    const answer = await providerPress(cell);
    expect.soft(answer).toBe(offered ? "accepted" : reason);
    const invitees = [{ address: guest, name: null, role: "required" as const }];
    let act: CalendarEventAct;
    if (word === "private_on_occurrence" || word === "guests_on_series") {
      const series = await weekly(w, { organizer: host });
      act = {
        kind: "calendar_event_update",
        eventId: series.id,
        base: series.updatedAt.toISOString(),
        audience: { organizer: host, guests: [] },
        scope:
          word === "private_on_occurrence" ? { kind: "occurrence", at: decemberDay } : { kind: "record" },
        change: word === "private_on_occurrence" ? { private: true } : { invitees },
      };
    } else if (word === "cancel_message") {
      await db.update(calEvents).set({ organizer: host }).where(eq(calEvents.id, w.eventId));
      await db.insert(calAttendees).values({
        accountId: w.accountId,
        eventId: w.eventId,
        address: guest,
        name: null,
        role: "required",
        answer: "accepted",
      });
      act = {
        kind: "calendar_event_delete",
        eventId: w.eventId,
        base: w.updatedAt,
        scope: { kind: "record" },
        audience: { organizer: host, guests: [guest] },
        cancellationMessage: "Practice cancelled",
      };
    } else
      act =
        word === "reminders_many"
          ? update(w, { alarms: [10, 30] })
          : create(
              w,
              word === "call_link"
                ? { callLink: "https://call.example.invalid/room" }
                : word === "guests"
                  ? { invitees }
                  : floatingTimes,
            );
    const press = record(c, randomUUID(), act, { capabilities: true });
    if (offered) await expect.soft(press).resolves.toMatchObject({ answer: { write: { state: "pending" } } });
    else {
      await expect.soft(press).rejects.toMatchObject({ details: { reason } });
      expect.soft((await rowsOf(w.accountId)).length).toBe(0);
    }
    expect(
      (await calendarFeed.build(c.db, w.accountId, "calendar_connection", [w.connectionId])).get(
        w.connectionId,
      )?.capabilities,
    ).toBeUndefined();
    const connection = (
      await capabilityFeed.build(c.db, w.accountId, "calendar_connection", [w.connectionId])
    ).get(w.connectionId)!;
    const calendar = (await capabilityFeed.build(c.db, w.accountId, "calendar", [w.calendarId])).get(
      w.calendarId,
    )!;
    expect(calendarOffers(connection, calendar, word)).toBe(offered);
  });
  async function weekly(w: World, more: Partial<typeof calEvents.$inferInsert> = {}) {
    const [series] = await db
      .insert(calEvents)
      .values({
        accountId: w.accountId,
        calendarId: w.calendarId,
        providerId: `https://dav.example.test/cal/${w.accountId.slice(0, 6)}/term.ics`,
        versionTag: '"w1"',
        uid: `term-${w.accountId.slice(0, 6)}@example.test`,
        title: "Wheel class",
        place: "Studio 2",
        startKind: "zoned",
        startLocal: ["20261123", "090000"].join("T"),
        startZone: "Europe/Zurich",
        endKind: "zoned",
        endLocal: ["20261123", "100000"].join("T"),
        endZone: "Europe/Zurich",
        startsAt: new Date(["2026-11-23", "08:00:00Z"].join("T")),
        endsAt: new Date(["2027-01-25", "09:00:00Z"].join("T")),
        repeatRule: "FREQ=WEEKLY;BYDAY=MO;COUNT=10",
        ...more,
      })
      .returning({ id: calEvents.id, updatedAt: calEvents.updatedAt });
    await db.insert(calAlarms).values({
      accountId: w.accountId,
      eventId: series!.id,
      calendarId: null,
      minutesBefore: 15,
      method: "notice",
    });
    return series!;
  }
  const decemberDay = String(Date.UTC(2026, 11, 14, 8));
  it.each(["record", "occurrence", "following"] as const)(
    "reviews the generic CalDAV weekly %s removal from the card through the write door",
    async (kind) => {
      const b = await bench("caldav:local", true);
      try {
        const w = await world({ provider: "caldav" });
        await db
          .update(calConnections)
          .set({ serverUrl: b.cal.id })
          .where(eq(calConnections.id, w.connectionId));
        const at = (hour: number) => zoned(wall(2026, 11, 23, hour), "Europe/Zurich");
        const saved = await b.writer.create(
          b.c,
          b.cal,
          {
            key: { hex: "c".repeat(32) },
            event: {
              summary: "Practice",
              description: null,
              location: null,
              url: null,
              busy: true,
              private: false,
              start: at(9),
              end: at(10),
              rule: parseRRule("FREQ=WEEKLY;BYDAY=MO;COUNT=10"),
              attendees: [],
              alarms: [15],
            },
          },
          new AbortController().signal,
        );
        const item = saved.ok && saved.items[0];
        if (!item || item.kind !== "upsert" || !item.text)
          throw Error("The stand-in did not return the series.");
        const series = await weekly(w, {
          providerId: item.id,
          uid: item.event.uid,
          original: item.text,
          versionTag: item.version,
          organizer: null,
        });
        const c = ctx(w.accountId);
        const read = async (type: "calendar" | "calendar_connection" | "calendar_event", id: string) =>
          (await capabilityFeed.build(c.db, w.accountId, type, [id])).get(id)!;
        const calendar = await read("calendar", w.calendarId);
        const conn = await read("calendar_connection", w.connectionId);
        const event = await read("calendar_event", series.id);
        const frame = {
          engine: {
            store: { entries: (type: string) => [{ entity: type === "calendar" ? calendar : conn }] },
          },
        };
        const face = { ref: { event: series.id, occurrence: decemberDay }, recordId: series.id };
        const card = (copy: unknown) =>
          removableEvent(
            frame as never,
            { events: () => [{ record: copy }] } as never,
            face as never,
            [],
            intlZones(),
          );
        const current = card(event);
        expect(current?.record.deleteScopes).toEqual(["record", "occurrence", "following"]);
        expect(card({ ...event, deleteScopes: ["record"] })?.record.deleteScopes).toEqual(["record"]);
        if (!current) throw Error("Missing reviewed series.");
        const scope = kind === "record" ? ({ kind } as const) : { kind, at: decemberDay };
        const act = reviewedEventAct(
          { kind: "delete" },
          face as never,
          { ...current, exception: null },
          scope,
          "Europe/Zurich",
          intlZones(),
          randomUUID,
          guestUpdate(current.record, {}, scope).audience,
        );
        expect(act).toMatchObject({
          kind: "calendar_event_delete",
          scope,
          audience: { organizer: null, guests: [] },
        });
        const result = await record(c, randomUUID(), act, { capabilities: true, proven: {} });
        expect(result.answer.write).toMatchObject({ state: "pending", reason: null });
        const cached = {
          ...event,
          organizer: { address: ME, name: null },
          ownOrganizer: true,
          deleteScopes: undefined,
          deleteMembers: undefined,
        };
        expect(card(cached)?.record.deleteScopes?.slice().sort()).toEqual([
          "following",
          "occurrence",
          "record",
        ]);
        const unusual = {
          ...cached,
          repeat: { rules: ["FREQ=DAILY;BYMONTH=11,12"], added: [], excluded: [] },
        };
        expect(card(unusual)?.record.deleteScopes).toEqual(["record"]);
      } finally {
        await b.close();
      }
    },
  );
  async function weeklyWithException(
    w: World,
    provider: string,
    people: Pick<Partial<typeof calEvents.$inferInsert>, "organizer" | "myAnswer"> = {},
  ) {
    const uid = "weekly-clay";
    const shared = provider === "caldav" ? "weekly-member" : "master";
    const series = await weekly(w, { uid, providerId: shared, ...people });
    const day = ["2026-12-14", "08:00:00Z"].join("T");
    const child = await weekly(w, {
      uid,
      providerId: provider === "caldav" ? shared : "exception",
      ...people,
      versionTag: provider === "caldav" ? '"w1"' : '"changed-1"',
      recurrenceId: decemberDay,
      occurrenceAt: new Date(day),
      repeatRule: null,
      startLocal: ["20261214", "110000"].join("T"),
      endLocal: ["20261214", "120000"].join("T"),
      startsAt: new Date(["2026-12-14", "10:00:00Z"].join("T")),
      endsAt: new Date(["2026-12-14", "11:00:00Z"].join("T")),
    });
    return { series, child };
  }

  it.each([false, true])("selects only the calendar columns needed with capabilities %s", async (enabled) => {
    const w = await world({ provider: "caldav" });
    const c = ctx(w.accountId);
    // The transaction and the feed have distinct sessions with the same prototype.
    const session: typeof db._.session = Object.getPrototypeOf(db._.session);
    const spy = vi.spyOn(session, "prepareQuery");
    try {
      await record(c, randomUUID(), update(w, { title: "Practice" }), {
        capabilities: enabled,
        fixes: enabled,
      });
      await (enabled ? capabilityFeed : calendarFeed).build(c.db, w.accountId, "calendar", [w.calendarId]);
      const columns = spy.mock.calls
        .map(([q]) => q.sql.split(" from ")[0]!)
        .filter((sql) => sql.includes("native_move"));
      expect(columns).toEqual([
        'select "id", "connection_id", "access", ' + (enabled ? '"auto_schedule", ' : "") + '"native_move"',
        'select "cal_calendars"."id", "cal_calendars"."connection_id", "cal_calendars"."name", "cal_calendars"."color", "cal_calendars"."local_color", "cal_calendars"."access", "cal_calendars"."native_move", "cal_calendars"."auto_schedule", "cal_calendars"."shown", "cal_calendars"."time_zone", "cal_calendars"."availability_key", "cal_connections"."organizer_addresses", ' +
          (enabled ? '"cal_connections"."provider", ' : "") +
          '"cal_calendars"."window_start", "cal_calendars"."window_end", "cal_calendars"."last_synced_at", "cal_calendars"."error_code", "cal_calendars"."updated_at", ' +
          // The kind of source and the reader's number: together they say whether a file's time zones are read.
          '"cal_connections"."provider", "cal_calendars"."reader_revision"',
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(["google", "caldav", "microsoft"])(
    "limits the feed and door to Microsoft for %s",
    async (provider) => {
      const w = await world({ provider });
      const c = ctx(w.accountId);
      const options = { capabilities: ["microsoft"], fixes: ["microsoft"] };
      const feed = calendarFeedFor(options);
      for (const [kind, id] of [
        ["calendar", w.calendarId],
        ["calendar_connection", w.connectionId],
      ] as const) {
        const row = (await feed.build(c.db, w.accountId, kind, [id])).get(id);
        expect(row?.capabilities !== undefined).toBe(provider === "microsoft");
      }
      const press = record(
        c,
        randomUUID(),
        update(w, { callLink: "https://meet.example.test/lesson" }),
        options,
      );
      if (provider === "microsoft")
        await expect(press).rejects.toMatchObject({ details: { reason: "field_unwritable" } });
      else await expect(press).resolves.toMatchObject({ answer: { write: { state: "pending" } } });
    },
  );

  it("carries a moved Outlook day from the card to its own reviewed deletion", async () => {
    const w = await world({ provider: "microsoft" });
    const { series, child } = await weeklyWithException(w, "microsoft");
    const c = ctx(w.accountId);
    const events = await capabilityFeed.build(c.db, w.accountId, "calendar_event", [series.id, child.id]);
    const conn = (await capabilityFeed.build(c.db, w.accountId, "calendar_connection", [w.connectionId])).get(
      w.connectionId,
    );
    const calendar = (await capabilityFeed.build(c.db, w.accountId, "calendar", [w.calendarId])).get(
      w.calendarId,
    );
    const frame = {
      engine: { store: { entries: (type: string) => [{ entity: type === "calendar" ? calendar : conn }] } },
    };
    const port = { events: () => Array.from(events.values(), (record) => ({ record })) };
    const face = { ref: { event: series.id, occurrence: decemberDay }, recordId: child.id };
    const current = removableEvent(frame as never, port as never, face as never, [], intlZones());
    expect(current?.record.deleteScopes).toContain("occurrence");
    if (!current) throw Error("Missing reviewed series.");
    const scope = { kind: "occurrence" as const, at: decemberDay };
    const act = reviewedEventAct(
      { kind: "delete" },
      face as never,
      { ...current, exception: null },
      scope,
      "Europe/Zurich",
      intlZones(),
      randomUUID,
      guestUpdate(current.record, {}, scope).audience,
    );
    expect(act).toMatchObject({ eventId: child.id, base: child.updatedAt.toISOString(), scope });
    await expect(record(c, randomUUID(), act, { capabilities: true })).rejects.toThrow();
    expect(await rowsOf(w.accountId)).toEqual([]);
    const incomplete = calendarFeedFor({ capabilities: true });
    expect(
      (await incomplete.build(c.db, w.accountId, "calendar_event", [child.id])).get(child.id)?.deleteScopes,
    ).toBeUndefined();
    const result = await record(c, randomUUID(), act, { capabilities: true, fixes: true });
    expect(result.answer.write).toMatchObject({ state: "pending" });
    expect(await rowsOf(w.accountId)).toMatchObject([
      { eventId: series.id, payload: { exception: { id: child.id, occurrence: decemberDay } } },
    ]);
  });
});
