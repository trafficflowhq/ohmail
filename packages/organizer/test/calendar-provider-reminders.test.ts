import { calAlarms } from "@trafficflow/db";
import { AVAILABLE, eq, openWorld, seedConnection } from "./_calendar-world.js";
import { applyListing, storedCalendars } from "../src/calendar/calendars.js";
import { passDb, calendarPool, newCalendarSyncMemory } from "../src/calendar/index.js";
/**
 * A reminder kept at Google or Outlook becomes the stored reminder the alerts ring from, as a
 * CalDAV calendar's own does: read by the provider's reader, mapped to the rows the store keeps.
 */
import { intlZones } from "@ohmail/cal-core";
import type { ChangeItem, Connection, HttpPort } from "@ohmail/cal-providers";
import { makeReader as makeGoogleReader } from "@ohmail/cal-providers/google";
import { makeReader as makeMicrosoftReader, MS_GRAPH_BASE } from "@ohmail/cal-providers/microsoft";
import { describe, expect, it } from "vitest";
import { rowsOfObject } from "../src/calendar/index.js";

const zones = intlZones();
const never = new AbortController().signal;
const NOW = Date.UTC(2026, 10, 14, 12);

/** A request port that answers every address with one body. */
const answering = (body: unknown): HttpPort => ({
  async request(url) {
    return {
      arrived: true,
      status: 200,
      header: () => null,
      body: new TextEncoder().encode(JSON.stringify(body)),
      location: null,
      url,
      hops: 0,
    };
  },
});
const signedIn = (provider: "google" | "microsoft"): Connection => ({
  provider,
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: "t" }) },
  start: null,
});

function alarmsOf(items: readonly ChangeItem[]) {
  return items.flatMap((item) => {
    if (item.kind !== "upsert") return [];
    const mapped = rowsOfObject([item], { zones, ownAddresses: new Set() });
    if (!mapped.ok) throw new Error(mapped.reason);
    return mapped.rows.map((row) => [row.values.title, row.alarms]);
  });
}

describe("reminders kept at a provider are the stored reminders", () => {
  it("Google: the event's own, and the calendar's default where the event keeps it", async () => {
    const times = {
      start: { dateTime: "2026-11-19T09:00:00+01:00", timeZone: "Europe/Zurich" },
      end: { dateTime: "2026-11-19T10:00:00+01:00", timeZone: "Europe/Zurich" },
    };
    const body = {
      defaultReminders: [{ method: "popup", minutes: 30 }],
      nextSyncToken: "s",
      items: [
        {
          id: "a",
          iCalUID: "a@x.test",
          status: "confirmed",
          summary: "Own",
          ...times,
          reminders: {
            useDefault: false,
            overrides: [
              { method: "popup", minutes: 10 },
              { method: "email", minutes: 60 },
            ],
          },
        },
        {
          id: "b",
          iCalUID: "b@x.test",
          status: "confirmed",
          summary: "Usual",
          ...times,
          reminders: { useDefault: true },
        },
      ],
    };
    const reader = makeGoogleReader({ http: answering(body), clock: { now: () => NOW }, zones });
    const answer = await reader.readChanges(
      signedIn("google"),
      { id: "cal-1" },
      null,
      { limit: 250, cursor: null, window: null },
      never,
    );
    if (!answer.ok) throw new Error(answer.reason);
    expect(alarmsOf(answer.value.items)).toEqual([
      [
        "Own",
        [
          { minutesBefore: 10, method: "notice" },
          { minutesBefore: 60, method: "mail" },
        ],
      ],
      ["Usual", [{ minutesBefore: 30, method: "notice" }]],
    ]);
  });

  it("Microsoft: the one reminder Outlook keeps, and none where it is off", async () => {
    const at = {
      start: { dateTime: "2026-11-19T08:00:00", timeZone: "UTC" },
      end: { dateTime: "2026-11-19T09:00:00", timeZone: "UTC" },
      originalStartTimeZone: "UTC",
      originalEndTimeZone: "UTC",
    };
    const body = {
      value: [
        {
          id: "a",
          type: "singleInstance",
          changeKey: "1",
          subject: "On",
          ...at,
          isReminderOn: true,
          reminderMinutesBeforeStart: 20,
        },
        {
          id: "b",
          type: "singleInstance",
          changeKey: "1",
          subject: "Off",
          ...at,
          isReminderOn: false,
          reminderMinutesBeforeStart: 15,
        },
      ],
      "@odata.deltaLink": `${MS_GRAPH_BASE}/me/calendars/cal-1/calendarView/delta?done=1`,
    };
    const reader = makeMicrosoftReader({
      http: answering(body),
      clock: { now: () => NOW },
      zones,
      graphBase: MS_GRAPH_BASE,
    });
    const window = {
      start: { kind: "instant" as const, epochMs: Date.UTC(2026, 10, 16) },
      end: { kind: "instant" as const, epochMs: Date.UTC(2026, 11, 1) },
    };
    const answer = await reader.readChanges(
      signedIn("microsoft"),
      { id: "cal-1" },
      null,
      { limit: 250, cursor: null, window },
      never,
    );
    if (!answer.ok) throw new Error(answer.reason);
    expect(alarmsOf(answer.value.items)).toEqual([
      ["On", [{ minutesBefore: 20, method: "notice" }]],
      ["Off", []],
    ]);
  });
});

it.skipIf(!AVAILABLE)("stores calendar defaults, including a changed or removed default", async () => {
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
    const alarms = (calendarId: string) =>
      w.db
        .select({ minutesBefore: calAlarms.minutesBefore, method: calAlarms.method })
        .from(calAlarms)
        .where(eq(calAlarms.calendarId, calendarId))
        .orderBy(calAlarms.minutesBefore);
    for (const [timed, day, changed] of [
      [[15], [900, 1440], 1],
      [[15], [900, 1440], 0],
      [[30], [900, 1440], 1],
      [[30], [], 1],
      [[], [900], 1],
      [[], [], 1],
    ] as const) {
      const stored = await storedCalendars(w.db, key);
      expect(
        await applyListing(ctx, [{ ...info, defaultReminders: timed, defaultDayReminders: day }], stored),
      ).toMatchObject({ ok: true, changed });
      const [row] = await storedCalendars(w.db, key);
      // Each kind under its own word, so that a whole day never takes a timed event's reminder.
      expect(await alarms(row!.id)).toEqual(
        [
          ...timed.map((minutesBefore) => ({ minutesBefore, method: "notice-timed" })),
          ...day.map((minutesBefore) => ({ minutesBefore, method: "notice-day" })),
        ].sort((x, y) => x.minutesBefore - y.minutesBefore),
      );
    }
    const stored = await storedCalendars(w.db, key);
    const many = [5, 10, 15, 20, 25, 30, 90000];
    await applyListing(ctx, [{ ...info, defaultReminders: many, defaultDayReminders: many }], stored);
    const id = stored[0]!.id;
    // Bounded, each kind by itself: what a new event may carry, and no more.
    for (const method of ["notice-timed", "notice-day"])
      expect((await alarms(id)).filter((a) => a.method === method).map((a) => a.minutesBefore)).toEqual([
        5, 10, 15, 20, 25,
      ]);
    // A listing that names no defaults (the fixes off) leaves what is stored.
    await applyListing(ctx, [info], await storedCalendars(w.db, key));
    expect(await alarms(id)).toHaveLength(10);
  } finally {
    await w.close();
  }
});
