import { describe, expect, it } from "vitest";
import { dayAtIn, resurfaceHorizonsIn, returnDayIn } from "../../src/reader/resurface-times.js";

const ZURICH = "Europe/Zurich";
const at = (month: number, day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, month - 1, day, hour, minute));

describe("the day a letter comes back, as a line names it", () => {
  /* 01:00 on 26 December in Zurich. */
  const small = at(12, 26, 0);
  const first = (now: Date, hour: string) => resurfaceHorizonsIn(now, hour, ZURICH).tomorrow;

  it("in the small hours the coming morning is this morning, and an afternoon hour is today", () => {
    expect(returnDayIn(first(small, "09:00").iso, small, ZURICH)).toBe("thisMorning");
    expect(returnDayIn(first(small, "11:59").iso, small, ZURICH)).toBe("thisMorning");
    expect(returnDayIn(first(small, "12:00").iso, small, ZURICH)).toBe("today");
    expect(returnDayIn(first(small, "18:30").iso, small, ZURICH)).toBe("today");
  });

  it("an hour already gone in the small hours, and any hour by day, is tomorrow", () => {
    expect(returnDayIn(first(small, "00:30").iso, small, ZURICH)).toBe("tomorrow");
    const noon = at(12, 26, 11);
    expect(returnDayIn(first(noon, "09:00").iso, noon, ZURICH)).toBe("tomorrow");
    expect(returnDayIn(first(noon, "18:30").iso, noon, ZURICH)).toBe("tomorrow");
  });

  it("the word turns at midnight and not before it", () => {
    const booked = dayAtIn("2026-12-27", "09:00", ZURICH).iso;
    expect(returnDayIn(booked, at(12, 26, 22, 59), ZURICH)).toBe("tomorrow");
    expect(returnDayIn(booked, at(12, 26, 23), ZURICH)).toBe("thisMorning");
    expect(returnDayIn(booked, at(12, 27, 23), ZURICH)).toBe("otherDay");
    expect(returnDayIn(booked, at(12, 25, 22, 59), ZURICH)).toBe("otherDay");
  });

  it("the night the clocks go back is one day of 25 hours", () => {
    /* 00:10 on Sunday 25 October, before the change; 23:30 that night is more than 24 hours on. */
    const now = at(10, 24, 22, 10);
    const late = dayAtIn("2026-10-25", "23:30", ZURICH).iso;
    expect(Date.parse(late) - now.getTime()).toBeGreaterThan(24 * 3_600_000);
    expect(returnDayIn(late, now, ZURICH)).toBe("today");
    expect(returnDayIn(first(now, "09:00").iso, now, ZURICH)).toBe("thisMorning");
  });

  it("the night the clocks go forward is one day of 23 hours", () => {
    /* 00:10 on Sunday 29 March, before the change; 00:05 on Monday is less than 23 hours on. */
    const now = at(3, 28, 23, 10);
    const monday = dayAtIn("2026-03-30", "00:05", ZURICH).iso;
    expect(Date.parse(monday) - now.getTime()).toBeLessThan(23 * 3_600_000);
    expect(returnDayIn(monday, now, ZURICH)).toBe("tomorrow");
    expect(returnDayIn(first(now, "09:00").iso, now, ZURICH)).toBe("thisMorning");
  });

  it("one booking is another day for a reader whose calendar stands elsewhere", () => {
    const booked = at(12, 26, 8).toISOString();
    expect(returnDayIn(booked, small, ZURICH)).toBe("thisMorning");
    expect(returnDayIn(booked, small, "America/New_York")).toBe("tomorrow");
    expect(returnDayIn(booked, small, "Pacific/Auckland")).toBe("today");
  });
});
