/**
 * A file that exported the Asia/Hebron clock as "Office/Local": the weekly series must be told by
 * a zone the platform knows, via the Exchange mappings, not left with the file's own name. The same
 * export of Europe/Berlin keeps its name.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { writeComponent } from "../src/ical/component.js";
import { inKnownZones } from "../src/ical/known-zones.js";
import { vtimezoneFrom } from "../src/ical/vtimezone.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { instantOf } from "../src/time/arith.js";
import { instant, wall, zoned } from "../src/time/types.js";
import { intlZones } from "../src/time/zones.js";
import { oneEvent } from "./support.js";

const platform = intlZones();

/** The file's own zone text: the platform's zone written out, renamed to "Office/Local". */
function zoneText(zone: string): readonly string[] {
  const component = vtimezoneFrom(zone, platform, {
    startMs: Date.UTC(2026, 0, 1),
    endMs: Date.UTC(2029, 0, 1),
  });
  if (component === null) throw new Error("no definition written");
  const written = writeComponent(component);
  if (!written.ok) throw new Error(`not written: ${written.reason}`);
  return written.text.split(zone).join("Office/Local").trimEnd().split("\r\n");
}

function calendarOf(zone: string) {
  const result = readCalendar(
    oneEvent(
      ["DTSTART;TZID=Office/Local:20260105T090000", "DURATION:PT1H", "RRULE:FREQ=WEEKLY;COUNT=104"],
      zoneText(zone),
    ),
    DEFAULT_LIMITS,
  );
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
}

describe("a weekly series in a file zone that keeps another city's changing clock", () => {
  it("is told by Asia/Hebron when the file exported that clock", () => {
    const calendar = calendarOf("Asia/Hebron");
    const [event] = inKnownZones(calendar.events, calendar.timezones, platform);
    expect(event!.start).toEqual(zoned(wall(2026, 1, 5, 9), "Asia/Hebron"));
    expect(instantOf(event!.start!, platform)).toEqual(instant(Date.UTC(2026, 0, 5, 7)));
  });

  it("keeps the name of a clock already among the first list's cities", () => {
    const calendar = calendarOf("Europe/Berlin");
    const [event] = inKnownZones(calendar.events, calendar.timezones, platform);
    expect(event!.start).toEqual(zoned(wall(2026, 1, 5, 9), "Europe/Berlin"));
    expect(instantOf(event!.start!, platform)).toEqual(instant(Date.UTC(2026, 0, 5, 8)));
  });
});
