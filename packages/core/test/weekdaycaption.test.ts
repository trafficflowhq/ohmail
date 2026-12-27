import { describe, it, expect } from "vitest";
import { parseIcsEvent, icsRecurrence } from "../src/ics.js";

/**
 * A mailed invitation whose BYDAY lists the actual meeting days: with interval one the rule
 * meets every listed weekday, so the card must say "weekly on …", not the frequency alone.
 */
describe("icsRecurrence — weekday captions on mailed invitations", () => {
  const wrap = (rrule: string) =>
    ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "DTSTART:20261228T090000Z", rrule, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const saying = (rrule: string) => icsRecurrence(parseIcsEvent(wrap(rrule))!.recurrence);

  it("a daily, monthly or yearly rule with days reads as weekly on those days", () => {
    expect(saying("RRULE:FREQ=DAILY;BYDAY=MO,WE")).toEqual({ key: "weeklyOn", days: ["MO", "WE"] });
    expect(saying("RRULE:FREQ=MONTHLY;BYDAY=MO,WE")).toEqual({ key: "weeklyOn", days: ["MO", "WE"] });
    expect(saying("RRULE:FREQ=YEARLY;BYDAY=MO,WE")).toEqual({ key: "weeklyOn", days: ["MO", "WE"] });
  });

  it("a longer interval keeps the weeks wording for weekly, and nothing elsewhere", () => {
    const everyOtherDaily = parseIcsEvent(wrap("RRULE:FREQ=DAILY;INTERVAL=2;BYDAY=MO,WE"))!.recurrence;
    expect(everyOtherDaily).not.toBeNull();
    expect(icsRecurrence(everyOtherDaily)).toBeNull();
    expect(saying("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE")).toEqual({
      key: "everyNWeeksOn",
      n: 2,
      days: ["MO", "WE"],
    });
  });
});