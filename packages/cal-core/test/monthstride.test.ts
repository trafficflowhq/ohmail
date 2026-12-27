/** A month walk where only month days are named asks the month by its numbers, not by converting every day. */
import { describe, expect, it, vi } from "vitest";
import { walkRule } from "../src/recur/expand.js";
import { parseRRule } from "../src/recur/rrule.js";
import * as arith from "../src/time/arith.js";
import { wall, type Wall } from "../src/time/types.js";

const drain = (walk: ReturnType<typeof walkRule>): Wall[] => {
  const out: Wall[] = [];
  for (let x = walk.next(); x !== null; x = walk.next()) out.push(x);
  return out;
};

describe("the monthly stride without civil conversion", () => {
  it("answers a monthly day-of-month walk with no civilFromDays calls from expand.ts", () => {
    const walk = walkRule(parseRRule("FREQ=MONTHLY;BYMONTHDAY=31,-1")!, wall(2026, 1, 31, 9, 0, 0), {
      dateOnly: false,
      to: wall(2026, 3, 31, 23, 0, 0),
      maxSteps: 10_000,
      maxPerPeriod: 20_000,
    });
    const spy = vi.spyOn(arith, "civilFromDays");
    const got = drain(walk).map((x) => [x.month, x.day]);
    const calls = spy.mock.calls.length;
    spy.mockRestore();
    expect(got).toEqual([
      [1, 31],
      [2, 28],
      [3, 31],
    ]);
    expect(walk.steps).toBe(93);
    expect(walk.stoppedBy).toBeNull();
    expect(calls).toBe(0);
  });

  it("answers a yearly rule's selected months with no such calls", () => {
    const walk = walkRule(parseRRule("FREQ=YEARLY;BYMONTH=1,3;BYMONTHDAY=31")!, wall(2026, 1, 31, 9, 0, 0), {
      dateOnly: false,
      to: wall(2026, 3, 31, 23, 0, 0),
      maxSteps: 10_000,
      maxPerPeriod: 20_000,
    });
    const spy = vi.spyOn(arith, "civilFromDays");
    const got = drain(walk).map((x) => [x.month, x.day]);
    const calls = spy.mock.calls.length;
    spy.mockRestore();
    expect(got).toEqual([
      [1, 31],
      [3, 31],
    ]);
    expect(walk.stoppedBy).toBeNull();
    expect(calls).toBe(0);
  });

  it("still asks the whole month when a weekday is named too", () => {
    const walk = walkRule(parseRRule("FREQ=MONTHLY;BYMONTHDAY=1;BYDAY=SU")!, wall(2026, 2, 1, 9, 0, 0), {
      dateOnly: false,
      to: wall(2026, 4, 30, 23, 0, 0),
      maxSteps: 10_000,
      maxPerPeriod: 20_000,
    });
    expect(drain(walk).map((x) => [x.month, x.day])).toEqual([
      [2, 1],
      [3, 1],
    ]);
    expect(walk.stoppedBy).toBeNull();
  });
});
