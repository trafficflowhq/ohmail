/**
 * A weekly series in a file-defined zone that keeps one offset through its whole definition: the
 * series is told by an Etc zone at the same fixed offset. A definition that adds a change later
 * keeps the file's name.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { inKnownZones } from "../src/ical/known-zones.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { instantOf } from "../src/time/arith.js";
import { intlZones } from "../src/time/zones.js";
import { oneEvent } from "./support.js";

const platform = intlZones();

function firstTold(offset: string, change: readonly string[] = []) {
  const result = readCalendar(
    oneEvent(
      ["DTSTART;TZID=Office/Local:20150105T170000", "DURATION:PT1H", "RRULE:FREQ=WEEKLY"],
      [
        "BEGIN:VTIMEZONE",
        "TZID:Office/Local",
        "BEGIN:STANDARD",
        "DTSTART:19700101T000000",
        `TZOFFSETFROM:${offset}`,
        `TZOFFSETTO:${offset}`,
        "END:STANDARD",
        ...change,
        "END:VTIMEZONE",
      ],
    ),
    DEFAULT_LIMITS,
  );
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return inKnownZones(result.calendar.events, result.calendar.timezones, platform)[0]!;
}

describe("a weekly series in a file-defined zone with one clock", () => {
  it("is told by Etc/GMT-12 at plus twelve hours and by Etc/GMT+6 at minus six", () => {
    const east = firstTold("+1200");
    expect((east.start as { tzid: string }).tzid).toBe("Etc/GMT-12");
    expect(instantOf(east.start, platform)?.epochMs).toBe(Date.UTC(2015, 0, 5, 5));

    const west = firstTold("-0600");
    expect((west.start as { tzid: string }).tzid).toBe("Etc/GMT+6");
    expect(instantOf(west.start, platform)?.epochMs).toBe(Date.UTC(2015, 0, 5, 23));
  });

  it("keeps the file's name when the definition adds a change later on", () => {
    const event = firstTold("+1200", [
      "BEGIN:DAYLIGHT",
      "DTSTART:20190501T000000",
      "TZOFFSETFROM:+1200",
      "TZOFFSETTO:+1300",
      "END:DAYLIGHT",
    ]);
    expect((event.start as { tzid: string }).tzid).not.toBe("Etc/GMT-12");
  });
});
