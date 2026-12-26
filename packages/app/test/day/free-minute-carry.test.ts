/**
 * THE FREE-STRETCH WORDS: the minutes of a free stretch carry over into the hours once, so a stretch just under two
 * hours says two hours and not "one hour and sixty minutes".
 */
import { describe, expect, it, vi } from "vitest";
import { freeHours } from "../../src/day/DayView.js";

type Words = Parameters<typeof freeHours>[0];

function keyOnly(key: string, params?: Record<string, number>): string {
  return params === undefined ? key : `${key} ${JSON.stringify(params)}`;
}

describe("the free stretch words", () => {
  it("rounds the minutes once: a near-two-hour stretch says two hours", () => {
    const t = vi.fn(keyOnly);
    const text = freeHours(t as Words, 119.75);
    expect(t).toHaveBeenCalledTimes(1);
    expect(t).toHaveBeenCalledWith("freeHours", { hours: 2 });
    expect(text).toBe('freeHours {"hours":2}');
  });

  it("keeps fifty-nine minutes for a stretch a quarter minute under two hours", () => {
    const t = vi.fn(keyOnly);
    const text = freeHours(t as Words, 119.25);
    expect(t).toHaveBeenCalledTimes(1);
    expect(t).toHaveBeenCalledWith("freeHoursMinutes", { hours: 1, minutes: 59 });
    expect(text).toBe('freeHoursMinutes {"hours":1,"minutes":59}');
  });
});
