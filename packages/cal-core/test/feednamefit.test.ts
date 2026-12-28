/**
 * The subscription display limit applied where the name is read: a first name too long gives the
 * legacy name its place, while the core itself still returns the long text whole.
 */
import { describe, expect, it } from "vitest";
import { calendarInfo, readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

const info = (body: string) => {
  const text = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${body}\r\nEND:VCALENDAR\r\n`;
  const result = readCalendar(text, DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return calendarInfo(result.calendar);
};

const manyA = (count: number) => "A".repeat(count);

describe("a subscription name that fits the display limit", () => {
  it("lets the legacy name stand when the first name is over the limit", () => {
    const got = info(`NAME:${manyA(1025)}\r\nX-WR-CALNAME:Shifts`);
    expect(got.name).toBe("Shifts");
  });

  it("still returns the long name whole when no other name stands in", () => {
    const got = info(`NAME:${manyA(1025)}`);
    expect(got.name).toBe(manyA(1025));
  });

  it("keeps a name at the limit itself over the legacy name", () => {
    const got = info(`NAME:${manyA(1024)}\r\nX-WR-CALNAME:Shifts`);
    expect(got.name).toBe(manyA(1024));
  });
});
