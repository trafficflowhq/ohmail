import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, instantOf, intlZones, readCalendar, writeCalendar } from "../src/index.js";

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

describe("padded zone in TZID parameter", () => {
  it("resolves Europe/Zurich with space after equals", () => {
    const text = makeText("DTSTART;TZID= Europe/Zurich :20270301T090000");
    const result = readCalendar(text, DEFAULT_LIMITS);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("not read");

    const event = result.calendar.events[0];
    expect(event).toBeDefined();
    if (!event) throw new Error("no event");

    const start = event.start;
    expect(start).not.toBeNull();
    if (!start) throw new Error("no start");

    const inst = instantOf(start, intlZones());
    const expected = Date.parse("2027-03-01T08:00:00Z");
    expect(inst?.epochMs).toBe(expected);

    const written = writeCalendar(result.calendar);
    if (!written.ok) throw new Error("write failed");
    expect(written.text).toBe(text);
  });

  it("resolves quoted zone name with space padding", () => {
    const text = makeText('DTSTART;TZID= "Europe/Zurich":20270301T090000');
    const result = readCalendar(text, DEFAULT_LIMITS);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("not read");

    const event = result.calendar.events[0];
    expect(event).toBeDefined();
    if (!event) throw new Error("no event");

    const start = event.start;
    expect(start).not.toBeNull();
    if (!start) throw new Error("no start");

    const inst = instantOf(start, intlZones());
    const expected = Date.parse("2027-03-01T08:00:00Z");
    expect(inst?.epochMs).toBe(expected);

    const written = writeCalendar(result.calendar);
    if (!written.ok) throw new Error("write failed");
    expect(written.text).toBe(text);
  });

  it("unpadded zone name still works", () => {
    const text = makeText("DTSTART;TZID=Europe/Zurich:20270301T090000");
    const result = readCalendar(text, DEFAULT_LIMITS);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("not read");

    const event = result.calendar.events[0];
    expect(event).toBeDefined();
    if (!event) throw new Error("no event");

    const start = event.start;
    expect(start).not.toBeNull();
    if (!start) throw new Error("no start");

    const inst = instantOf(start, intlZones());
    const expected = Date.parse("2027-03-01T08:00:00Z");
    expect(inst?.epochMs).toBe(expected);

    const written = writeCalendar(result.calendar);
    if (!written.ok) throw new Error("write failed");
    expect(written.text).toBe(text);
  });
});
