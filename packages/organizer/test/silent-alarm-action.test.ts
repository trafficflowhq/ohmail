/**
 * A VALARM with ACTION:NONE is a reminder that does not alert: it must not become a notice, whatever
 * its trigger says. The event and its text stay whole.
 */
import { DEFAULT_LIMITS, eventOf, intlZones, readCalendar } from "@ohmail/cal-core";
import type { ChangeItem } from "@ohmail/cal-providers";
import { describe, expect, it } from "vitest";
import { rowsOfObject } from "../src/calendar/map.js";

const zones = intlZones();

function alarmsOf(text: string) {
  const parsed = readCalendar(text, DEFAULT_LIMITS);
  if (!parsed.ok) throw new Error("unreadable");
  const item: Extract<ChangeItem, { kind: "upsert" }> = {
    kind: "upsert",
    id: "e.ics",
    version: '"1"',
    event: eventOf(parsed.calendar.events[0]!.component),
    text,
  };
  const mapped = rowsOfObject([item], { zones, ownAddresses: new Set() });
  if (!mapped.ok) throw new Error(mapped.reason);
  return { row: mapped.rows[0]!, alarms: mapped.rows[0]!.alarms };
}

function ics(...alarms: readonly string[][]) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//x//EN",
    "BEGIN:VEVENT",
    "UID:oak",
    "DTSTAMP:20261226T100000Z",
    "DTSTART:20261226T100000Z",
    ...alarms.flat(),
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

const valarm = (trigger: string, action: string) =>
  ["BEGIN:VALARM", `TRIGGER:${trigger}`, `ACTION:${action}`, "END:VALARM", ""].join("\r\n");

describe("an explicitly silent alarm", () => {
  it("keeps the event whole but maps no reminder for ACTION:NONE", () => {
    const text = ics(valarm("-PT10M", "NONE"));
    const { row, alarms } = alarmsOf(text);
    expect(alarms).toEqual([]);
    expect(row.values.uid).toBe("oak");
    expect(row.values.original).toBe(text);
  });

  it("takes a lowercase none the same, and keeps the DISPLAY beside it", () => {
    const { alarms } = alarmsOf(ics(valarm("-PT10M", "none"), valarm("-PT15M", "DISPLAY")));
    expect(alarms).toEqual([{ minutesBefore: 15, method: "notice" }]);
  });

  it("still maps DISPLAY alone at ten", () => {
    const { alarms } = alarmsOf(ics(valarm("-PT10M", "DISPLAY")));
    expect(alarms).toEqual([{ minutesBefore: 10, method: "notice" }]);
  });
});
