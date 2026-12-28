/**
 * A file whose time lines begin with empty ones before the real ones: the changed occurrence writes
 * one DTSTART and one DTEND — the occurrence's own — not a pair of them beside the earlier week's.
 */
import { describe, expect, it } from "vitest";
import { readCalendar, zonesOf, type CalObject } from "../src/ical/calendar.js";
import { writeComponent } from "../src/ical/component.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { changedOccurrence } from "../src/recur/occurrence.js";
import { occurrenceOf, seriesOf } from "../src/recur/series.js";
import { instant } from "../src/time/types.js";
import { intlZones } from "../src/time/zones.js";
import { oneEvent } from "./support.js";

const platform = intlZones();
const tuesday = instant(Date.UTC(2026, 11, 8, 9));

function read(lines: readonly string[]): CalObject {
  const result = readCalendar(oneEvent(lines), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
}

/** The week's day as a changed occurrence, and the component written back as text. */
function day(lines: readonly string[]): string {
  const calendar = read(lines);
  const zones = zonesOf(calendar, platform);
  const occurrence = occurrenceOf(seriesOf(calendar.events, zones)[0]!, tuesday, zones);
  if (occurrence === null) throw new Error("the series has no such day");
  const written = writeComponent(changedOccurrence(occurrence, zones).component);
  if (!written.ok) throw new Error(`not written: ${written.reason}`);
  return written.text;
}

const pair = ["DTSTART:20261208T090000Z", "DTEND:20261208T100000Z"];
const id = "RECURRENCE-ID:20261208T090000Z";
const withEmptyLines = [
  "DTSTART:",
  "DTEND:",
  "DTSTART:20261201T090000Z",
  "DTEND:20261201T100000Z",
  "RRULE:FREQ=WEEKLY",
];
const withoutEmptyLines = ["DTSTART:20261201T090000Z", "DTEND:20261201T100000Z", "RRULE:FREQ=WEEKLY"];

/** The time lines and the id of the written component. */
function written(text: string): { times: string[]; ids: string[] } {
  const lines = text.split("\r\n");
  return {
    times: lines.filter((l) => l.startsWith("DTSTART") || l.startsWith("DTEND")),
    ids: lines.filter((l) => l.startsWith("RECURRENCE-ID")),
  };
}

describe("the exception of a weekly series whose time lines begin empty", () => {
  it("writes one pair of the day's own, not the earlier week's as well", () => {
    const { times, ids } = written(day(withEmptyLines));
    expect(times).toEqual(pair);
    expect(ids).toEqual([id]);
  });

  it("writes the same pair when the empty lines were never there", () => {
    const { times, ids } = written(day(withoutEmptyLines));
    expect(times).toEqual(pair);
    expect(ids).toEqual([id]);
  });
});
