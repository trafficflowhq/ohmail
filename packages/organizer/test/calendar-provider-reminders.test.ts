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
