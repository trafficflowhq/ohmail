/**
 * An added RDATE period that runs longer than the series' own length keeps that length when the
 * day becomes a changed occurrence, beside a master with a duration and a master without one,
 * while a plain added time keeps the duration it inherits.
 */
import { describe, expect, it } from "vitest";
import { readCalendar, zonesOf, type CalObject } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { changedOccurrence } from "../src/recur/occurrence.js";
import { occurrenceOf, seriesOf } from "../src/recur/series.js";
import { instant } from "../src/time/types.js";
import { intlZones } from "../src/time/zones.js";
import { oneEvent } from "./support.js";

const platform = intlZones();
const morning = instant(Date.UTC(2026, 0, 10, 10));
const tenMs = Date.UTC(2026, 0, 10, 10);
const halfMs = Date.UTC(2026, 0, 10, 10, 30);
const lateMs = Date.UTC(2026, 0, 10, 11, 30);

const masterStart = "DTSTART:20260101T100000Z";
const longPeriod = "RDATE;VALUE=PERIOD:20260110T100000Z/20260110T113000Z";
const plainTime = "RDATE:20260110T100000Z";

function read(lines: readonly string[]): CalObject {
  const result = readCalendar(oneEvent(lines), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
}

/** The day as the series has it, as the changed occurrence, and as the calendar holds it once the exception stands beside the series. */
function walk(lines: readonly string[]) {
  const calendar = read(lines);
  const zones = zonesOf(calendar, platform);
  const before = occurrenceOf(seriesOf(calendar.events, zones)[0]!, morning, zones);
  if (before === null) throw new Error("the series has no such day");
  const changed = changedOccurrence(before, zones);
  const after = occurrenceOf(seriesOf([...calendar.events, changed], zones)[0]!, morning, zones);
  if (after === null) throw new Error("the calendar holds no such day");
  return { before, changed, after };
}

describe("the length of an extra meeting when it becomes an exception", () => {
  it("keeps a long added period's end with a duration on the master", () => {
    const { before, changed, after } = walk([masterStart, "DURATION:PT30M", longPeriod]);
    expect([before.start, before.end]).toEqual([instant(tenMs), instant(lateMs)]);
    expect(changed.duration).toBeNull();
    expect([after.start, after.end]).toEqual([instant(tenMs), instant(lateMs)]);
  });

  it("keeps a long added period's end with no duration on the master", () => {
    const { before, changed, after } = walk([masterStart, longPeriod]);
    expect([before.start, before.end]).toEqual([instant(tenMs), instant(lateMs)]);
    expect(changed.duration).toBeNull();
    expect([after.start, after.end]).toEqual([instant(tenMs), instant(lateMs)]);
  });

  it("keeps the inherited duration for a plain added time", () => {
    const { changed, after } = walk([masterStart, "DURATION:PT30M", plainTime]);
    expect(changed.duration).not.toBeNull();
    expect([after.start, after.end]).toEqual([instant(tenMs), instant(halfMs)]);
  });
});
