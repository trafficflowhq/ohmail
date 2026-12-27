import { describe, expect, it } from "vitest";
import { parseRRule } from "@ohmail/app-logic/calendar";
import { repeatOnDay } from "../../src/calendar/repeat.js";

describe("moving a new appointment keeps a custom repeat usable", () => {
  it("moves a three-week Tuesday rule to the new weekday with its stride and count", () => {
    const rule = parseRRule(
      repeatOnDay("FREQ=WEEKLY;INTERVAL=3;BYDAY=TU;COUNT=4", "2026-12-22", "2027-01-13"),
    );
    expect(rule).not.toBeNull();
    expect(rule!.freq).toBe("WEEKLY");
    expect(rule!.interval).toBe(3);
    expect(rule!.count).toBe(4);
    expect(rule!.byDay.map((day) => day.weekday)).toEqual(["WE"]);
  });

  it("moves a two-month rule on the 22nd to the 13th with its stride and count", () => {
    const rule = parseRRule(
      repeatOnDay("FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=22;COUNT=4", "2026-12-22", "2027-01-13"),
    );
    expect(rule).not.toBeNull();
    expect(rule!.freq).toBe("MONTHLY");
    expect(rule!.interval).toBe(2);
    expect(rule!.count).toBe(4);
    expect(rule!.byMonthDay).toEqual([13]);
  });

  it("leaves a repeat of several chosen days byte-identical", () => {
    expect(repeatOnDay("FREQ=WEEKLY;INTERVAL=3;BYDAY=TU,TH", "2026-12-22", "2027-01-13")).toBe(
      "FREQ=WEEKLY;INTERVAL=3;BYDAY=TU,TH",
    );
  });
});
