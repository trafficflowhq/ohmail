import { applyListing, storedCalendars } from "../packages/organizer/src/calendar/calendars.js";
import { passDb, calendarPool, newCalendarSyncMemory } from "../packages/organizer/src/calendar/index.js";
/** The editor, service and provider storage meet here so their packages stay independent. */
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { calAlarms, calCalendars, calEvents, calWrites } from "@trafficflow/db";
import { dbFor, type Db } from "@trafficflow/services";
import { CALENDAR_BUILDERS, calendarExport, recordCalendarWrite } from "@trafficflow/services/calendar";
import { draftOfRecord, eventChanges } from "../packages/app/src/calendar/edit-draft.js";
import { fieldsOfDraft, startDraft } from "../packages/app/src/calendar/event-draft.js";
import { AVAILABLE, eq, openWorld, seedConnection } from "../packages/organizer/test/_calendar-world.js";

it.skipIf(!AVAILABLE)("records only the title sent by the editor on a private busy event", async () => {
  const w = await openWorld();
  try {
    const { accountId, connectionId } = await seedConnection(w, { provider: "microsoft", credential: null });
    const calendarId = randomUUID();
    const eventId = randomUUID();
    await w.db.insert(calCalendars).values({
      id: calendarId, accountId, connectionId, providerId: "studio", name: "Studio", access: "owner",
    });
    await w.db.insert(calEvents).values({
      id: eventId, accountId, calendarId, providerId: "kiln", versionTag: '"one"', uid: "kiln",
      title: "Kiln check", private: true, busy: true, portableCopy: true,
      startKind: "instant", startLocal: ["20261118", "090000Z"].join("T"),
      endKind: "instant", endLocal: ["20261118", "100000Z"].join("T"),
      startsAt: new Date(Date.UTC(2026, 10, 18, 9)), endsAt: new Date(Date.UTC(2026, 10, 18, 10)),
    });
    const db = dbFor(w.db as unknown as Db, accountId);
    const event = (await CALENDAR_BUILDERS.calendar_event(db, accountId, [eventId])).get(eventId)!;
    const calendar = (await CALENDAR_BUILDERS.calendar(db, accountId, [calendarId])).get(calendarId)!;
    const zone = "Europe/Zurich";
    const { draft } = draftOfRecord(event, zone);
    const change = eventChanges(event, { ...draft, title: "New title" }, calendar, zone)!;
    expect(change).toEqual({ title: "New title" });
    await recordCalendarWrite({ db, accountId, userId: null, now: () => new Date(), requestId: randomUUID() }, "edit-title", {
      kind: "calendar_event_update", eventId, base: event.updatedAt, scope: { kind: "record" }, change,
    });
    const [row] = await w.db.select({ payload: calWrites.payload }).from(calWrites).where(eq(calWrites.accountId, accountId));
    expect(row?.payload).toMatchObject({ act: { change: { title: "New title" } } });
    expect((row?.payload as { act: { change: unknown } }).act.change).toEqual(change);
  } finally {
    await w.close();
  }
});

it.skipIf(!AVAILABLE)(
  "keeps a calendar's default reminders for timed events and for whole days apart, from the listing to a new event",
  async () => {
    const w = await openWorld();
    try {
      const { accountId, connectionId } = await seedConnection(w, {
        provider: "caldav",
        credential: null,
        serverUrl: "https://dav.studio.example/",
      });
      const key = { accountId, id: connectionId };
      const ctx = {
        db: passDb(calendarPool(w.db), accountId),
        key,
        memory: newCalendarSyncMemory(),
        halted: () => false,
      };
      const info = {
        id: "https://dav.studio.example/home/studio/",
        name: "Studio",
        color: null,
        zone: null,
        writable: true,
        byToken: false,
      };
      const served = async (id: string) =>
        (await CALENDAR_BUILDERS.calendar(dbFor(w.db as unknown as Db, accountId), accountId, [id])).get(id)!;
      const zone = "Europe/Zurich";
      const timedEvent = { ...startDraft("2026-11-16", 9 * 60), title: "Firing" };
      const wholeDay = { ...timedEvent, allDay: true };
      const notices = (minutes: readonly number[]) => minutes.map((minutesBefore) => ({ minutesBefore, method: "notice" }));
      // A build older than the two lists knows `defaultAlarms` alone and starts every new event with it, a whole day too.
      const olderBuild = (record: { defaultAlarms: { minutesBefore: number }[] }) =>
        record.defaultAlarms.map((alarm) => alarm.minutesBefore);
      for (const [timed, day, changed, shared] of [
        [[15], [900], 1, []],
        [[15], [900], 0, []],
        [[15], [], 1, []],
        [[], [900], 1, []],
        [[30, 60], [900, 1440], 1, []],
        [[15, 60], [60, 900], 1, [60]],
      ] as const) {
        const stored = await storedCalendars(w.db, key);
        expect(
          await applyListing(ctx, [{ ...info, defaultReminders: timed, defaultDayReminders: day }], stored),
        ).toMatchObject({ ok: true, changed });
        const [row] = await storedCalendars(w.db, key);
        const record = await served(row!.id);
        expect([record.defaultTimedAlarms, record.defaultDayAlarms]).toEqual([notices(timed), notices(day)]);
        // The one list an older build reads holds only what both kinds share: it never puts a timed event's reminder on a whole day.
        expect(olderBuild(record)).toEqual(shared);
        // A new event starts with the reminders of its own kind only.
        expect(fieldsOfDraft(timedEvent, record, zone)?.alarms).toEqual(timed);
        expect(fieldsOfDraft(wholeDay, record, zone)?.alarms).toEqual(day);
        // A reminder the person chose stands, whatever the calendar's own.
        expect(fieldsOfDraft({ ...wholeDay, alarms: [5] }, record, zone)?.alarms).toEqual([5]);
        // The account's export says each reminder with the word a reminder always had, never the store's own two words,
        // and one that both kinds hold once.
        const exported = await calendarExport(dbFor(w.db as unknown as Db, accountId), accountId);
        expect(exported?.connections[0]?.calendars[0]?.defaultAlerts).toEqual(
          notices([...new Set([...timed, ...day])].sort((a, b) => a - b)),
        );
      }
      const [row] = await storedCalendars(w.db, key);
      // No default of either kind: the calendar names none, and a new event starts with none.
      await applyListing(ctx, [{ ...info, defaultReminders: [], defaultDayReminders: [] }], await storedCalendars(w.db, key));
      const none = await served(row!.id);
      expect([none.defaultAlarms, "defaultTimedAlarms" in none, "defaultDayAlarms" in none]).toEqual([[], false, false]);
      expect([fieldsOfDraft(timedEvent, none, zone)?.alarms, fieldsOfDraft(wholeDay, none, zone)?.alarms]).toEqual([[], []]);
      // Bounded, each kind by itself.
      const many = [5, 10, 15, 20, 25, 30, 90000];
      await applyListing(ctx, [{ ...info, defaultReminders: many, defaultDayReminders: many }], await storedCalendars(w.db, key));
      const bounded = await served(row!.id);
      expect([bounded.defaultTimedAlarms, bounded.defaultDayAlarms]).toEqual([notices([5, 10, 15, 20, 25]), notices([5, 10, 15, 20, 25])]);
      // Two lists that are the same are every event's, for an older build too.
      expect(olderBuild(bounded)).toEqual([5, 10, 15, 20, 25]);
      // A calendar whose reminders were stored as one list (a copy of an older record) serves them as before: for both kinds.
      const older = randomUUID();
      await w.db.insert(calCalendars).values({ id: older, accountId, connectionId, providerId: "older", name: "Older", access: "owner" });
      await w.db.insert(calAlarms).values({ accountId, calendarId: older, minutesBefore: 30 });
      const whole = await served(older);
      expect([whole.defaultAlarms, "defaultTimedAlarms" in whole, "defaultDayAlarms" in whole]).toEqual([notices([30]), false, false]);
      expect([fieldsOfDraft(timedEvent, whole, zone)?.alarms, fieldsOfDraft(wholeDay, whole, zone)?.alarms]).toEqual([[30], [30]]);
      // A reminder stored under a word of before is exported as it is stored, a repeated one too, as before.
      await w.db.insert(calAlarms).values([
        { accountId, calendarId: older, minutesBefore: 30 },
        { accountId, calendarId: older, minutesBefore: 45, method: "mail" },
      ]);
      const carried = await calendarExport(dbFor(w.db as unknown as Db, accountId), accountId);
      expect(carried?.connections[0]?.calendars.find((calendar) => calendar.name === "Older")?.defaultAlerts).toEqual([
        { minutesBefore: 30, method: "notice" },
        { minutesBefore: 30, method: "notice" },
        { minutesBefore: 45, method: "mail" },
      ]);
    } finally {
      await w.close();
    }
  },
);
