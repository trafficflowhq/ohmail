/**
 * A weekly 09:00 series in a file zone that changes clocks as Asia/Almaty's did: the platform's
 * Asia/Almaty keeps that clock over the series' days, so the series is told there. A definition
 * that keeps one offset all through is told by Asia/Dhaka, the earliest matching clock.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { inKnownZones } from "../src/ical/known-zones.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { instantOf } from "../src/time/arith.js";
import { instant, wall, zoned, type ZoneSource } from "../src/time/types.js";
import { intlZones } from "../src/time/zones.js";
import { oneEvent } from "./support.js";

/** Almaty's change is here by hand: releases of the platform's own table differ in its days. */
const others = intlZones();
const platform: ZoneSource = {
  offsetAt: (tzid, at, left) =>
    tzid === "Asia/Almaty"
      ? at < Date.UTC(2024, 1, 29, 18)
        ? 21600000
        : 18000000
      : others.offsetAt(tzid, at, left),
};

function calendarOf(start: string, offset: string) {
  const result = readCalendar(
    oneEvent(
      [`DTSTART;TZID=Office/Local:${start}`, "DURATION:PT1H", "RRULE:FREQ=WEEKLY"],
      [
        "BEGIN:VTIMEZONE",
        "TZID:Office/Local",
        "BEGIN:STANDARD",
        "DTSTART:20240301T000000",
        "TZOFFSETFROM:+0600",
        `TZOFFSETTO:${offset}`,
        "END:STANDARD",
        "END:VTIMEZONE",
      ],
    ),
    DEFAULT_LIMITS,
  );
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
}

describe("a weekly series in a file zone that changes clocks like Almaty's", () => {
  it("is told by Asia/Almaty and reads as the moment it is, before and after the change", () => {
    const before = calendarOf("20240226T090000", "+0500");
    const [first] = inKnownZones(before.events, before.timezones, platform);
    expect(first!.start).toEqual(zoned(wall(2024, 2, 26, 9), "Asia/Almaty"));
    expect(instantOf(first!.start!, platform)).toEqual(instant(Date.UTC(2024, 1, 26, 3)));
    expect(first!.component).toBe(before.events[0]!.component);

    const after = calendarOf("20240304T090000", "+0500");
    const [second] = inKnownZones(after.events, after.timezones, platform);
    expect(second!.start).toEqual(zoned(wall(2024, 3, 4, 9), "Asia/Almaty"));
    expect(instantOf(second!.start!, platform)).toEqual(instant(Date.UTC(2024, 2, 4, 4)));
    expect(second!.component).toBe(after.events[0]!.component);
  });

  it("is told by Asia/Dhaka when the definition keeps plus six all through", () => {
    const calendar = calendarOf("20240304T090000", "+0600");
    const [event] = inKnownZones(calendar.events, calendar.timezones, platform);
    expect(event!.start).toEqual(zoned(wall(2024, 3, 4, 9), "Asia/Dhaka"));
    expect(instantOf(event!.start!, platform)).toEqual(instant(Date.UTC(2024, 2, 4, 3)));
    expect(event!.component).toBe(calendar.events[0]!.component);
  });
});
