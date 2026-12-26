/**
 * A private zone whose name holds an escaped comma: the event asks for the decoded name, the
 * definition keeps the text as the file wrote it. The decoded name must still reach the observances.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, fileZones, instantOf, readCalendar } from "../src/index.js";

/** The definition as the file writes it; the event names the zone with the escape decoded. */
const written = String.raw`BEGIN:VCALENDAR
BEGIN:VTIMEZONE
TZID:Club\,East
BEGIN:STANDARD
DTSTART:20200101T000000
TZOFFSETFROM:+0230
TZOFFSETTO:+0230
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
UID:a
DTSTART;TZID="Club,East":20261226T100000
END:VEVENT
END:VCALENDAR`;

/** Both spellings defined, the literal one at a different offset. */
const bothNames = String.raw`BEGIN:VCALENDAR
BEGIN:VTIMEZONE
TZID:Club\,East
BEGIN:STANDARD
DTSTART:20200101T000000
TZOFFSETFROM:+0230
TZOFFSETTO:+0230
END:STANDARD
END:VTIMEZONE
BEGIN:VTIMEZONE
TZID:Club,East
BEGIN:STANDARD
DTSTART:20200101T000000
TZOFFSETFROM:+0100
TZOFFSETTO:+0100
END:STANDARD
END:VTIMEZONE
END:VCALENDAR`;

const read = (source: string) => {
  const result = readCalendar(source, DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
};

const morning = Date.UTC(2026, 11, 26, 7, 30);

describe("a zone name with an escaped comma", () => {
  it("resolves the meeting when the event asks for the decoded name", () => {
    const calendar = read(written);
    const start = calendar.events[0]!.start;
    expect(start.kind).toBe("zoned");
    if (start.kind !== "zoned") throw new Error("the start is not a clock time in a zone");
    expect(instantOf(start, fileZones(calendar.timezones))?.epochMs).toBe(morning);
  });

  it("keeps the raw name and the literal name apart when both are defined", () => {
    const zones = fileZones(read(bothNames).timezones);
    expect(zones.offsetAt("Club\\,East", morning)).toBe(9_000_000);
    expect(zones.offsetAt("Club,East", morning)).toBe(3_600_000);
  });
});
