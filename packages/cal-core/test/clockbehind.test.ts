import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, instantOf, intlZones, readCalendar } from "../src/index.js";
import { formatContentLine, parseContentLine } from "../src/ical/lines.js";

const makeText = (dtstart: string) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:demo",
    dtstart,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");

const zonedStart = (dtstart: string) => {
  const result = readCalendar(makeText(dtstart), DEFAULT_LIMITS);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("not read");
  const start = result.calendar.events[0]?.start;
  expect(start).not.toBeNull();
  if (!start) throw new Error("no start");
  return start;
};

describe("empty or bare TZID parameter before a named zone", () => {
  it("empty TZID value falls through to the named zone", () => {
    const start = zonedStart("DTSTART;TZID=;TZID=Europe/Zurich:20261226T090000");
    expect(start.kind).not.toBe("floating");
    expect(instantOf(start, intlZones())?.epochMs).toBe(Date.parse("2026-12-26T08:00:00Z"));
  });

  it("bare TZID falls through to the named zone", () => {
    const start = zonedStart("DTSTART;TZID;tzid=Europe/Zurich:20261226T090000");
    expect(start.kind).not.toBe("floating");
    expect(instantOf(start, intlZones())?.epochMs).toBe(Date.parse("2026-12-26T08:00:00Z"));
  });

  it("keeps the first named zone when one follows an empty one", () => {
    const line = "DTSTART;TZID=Europe/Paris;TZID=Europe/Zurich:20261226T090000";
    expect(formatContentLine(parseContentLine(line)!)).toBe(line);
  });

  it("keeps the first named zone when a bare one precedes it", () => {
    const line = "DTSTART;TZID;tzid=Europe/Zurich:20261226T090000";
    expect(formatContentLine(parseContentLine(line)!)).toBe(line);
  });
});
