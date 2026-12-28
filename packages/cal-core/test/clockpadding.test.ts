import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, readCalendar, writeCalendar } from "../src/index.js";

const makeText = (dtstart: string) => {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:demo",
    dtstart,
    "RRULE:FREQ=DAILY;COUNT=2",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ];
  return lines.join("\r\n");
};

describe("zone field that holds only padding", () => {
  it("reads three spaces as floating with a wall hour of nine", () => {
    const text = makeText("DTSTART;TZID=   :20270301T090000");
    const result = readCalendar(text, DEFAULT_LIMITS);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("not read");

    const event = result.calendar.events[0];
    expect(event).toBeDefined();
    if (!event) throw new Error("no event");

    const start = event.start;
    expect(start).toEqual({
      kind: "floating",
      wall: { year: 2027, month: 3, day: 1, hour: 9, minute: 0, second: 0 },
    });
  });

  it("reads a tab as floating with a wall hour of nine", () => {
    const text = makeText("DTSTART;TZID=\t:20270301T090000");
    const result = readCalendar(text, DEFAULT_LIMITS);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("not read");

    const event = result.calendar.events[0];
    expect(event).toBeDefined();
    if (!event) throw new Error("no event");

    expect(event.start).toEqual({
      kind: "floating",
      wall: { year: 2027, month: 3, day: 1, hour: 9, minute: 0, second: 0 },
    });
  });

  it("keeps the exact text on the round trip for both paddings", () => {
    for (const padding of ["   ", "\t"]) {
      const text = makeText(`DTSTART;TZID=${padding}:20270301T090000`);
      const result = readCalendar(text, DEFAULT_LIMITS);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("not read");

      const written = writeCalendar(result.calendar);
      if (!written.ok) throw new Error("write failed");
      expect(written.text).toBe(text);
    }
  });

  it("keeps searching when a padded zone is followed by a named one", () => {
    const text = makeText("DTSTART;TZID=   ;TZID=Europe/Zurich:20270301T090000");
    const result = readCalendar(text, DEFAULT_LIMITS);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("not read");

    const event = result.calendar.events[0];
    expect(event).toBeDefined();
    if (!event) throw new Error("no event");

    expect(event.start).toEqual({
      kind: "zoned",
      wall: { year: 2027, month: 3, day: 1, hour: 9, minute: 0, second: 0 },
      tzid: "Europe/Zurich",
    });
  });
});
