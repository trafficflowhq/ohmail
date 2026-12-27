/**
 * A meeting kept whole when a broken time line stands before its real times.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

function read(events: string): { start: unknown; end: unknown } {
  const source = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:a", ...events, "END:VEVENT", "END:VCALENDAR"].join(
    "\n",
  );
  const result = readCalendar(source, DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar.events[0];
}

describe("a meeting with broken time lines before usable ones", () => {
  it("keeps the first valid start and end when a broken pair comes first", () => {
    const event = read(["DTSTART:", "DTEND:bad", "DTSTART:20261228T090000Z", "DTEND:20261228T100000Z"]);
    expect(event.start).toEqual({ kind: "instant", epochMs: Date.UTC(2026, 11, 28, 9) });
    expect(event.end).toEqual({ kind: "instant", epochMs: Date.UTC(2026, 11, 28, 10) });
  });

  it("still takes the first pair when it is the valid one", () => {
    const event = read(["DTSTART:20261228T070000Z", "DTEND:20261228T080000Z"]);
    expect(event.start).toEqual({ kind: "instant", epochMs: Date.UTC(2026, 11, 28, 7) });
    expect(event.end).toEqual({ kind: "instant", epochMs: Date.UTC(2026, 11, 28, 8) });
  });
});
