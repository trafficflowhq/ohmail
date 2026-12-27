/**
 * A calendar that lists a leap second (BYSECOND=60) keeps its repeat: 60 is read as the :59 second
 * it stands in for, the way parseDateTime already reads a leap second in a date-time.
 */
import { describe, expect, it } from "vitest";
import { readCalendar, writeCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { parseRRule } from "../src/recur/rrule.js";

const text = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:a",
  "DTSTART:20161231T235960Z",
  "RRULE:FREQ=YEARLY;BYSECOND=60,59,30",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

describe("a rule that lists a leap second", () => {
  it("keeps the rule on a calendar whose start falls in a leap second", () => {
    const read = readCalendar(text, DEFAULT_LIMITS);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.calendar.events[0]!.rules[0]!.rule?.bySecond).toEqual([59, 30]);
    const written = writeCalendar(read.calendar);
    expect(written.ok).toBe(true);
    if (!written.ok) return;
    expect(written.text).toContain("RRULE:FREQ=YEARLY;BYSECOND=60,59,30");
  });

  it("still refuses a minute above 59", () => {
    expect(parseRRule("FREQ=HOURLY;BYMINUTE=60")).toBeNull();
  });
});
