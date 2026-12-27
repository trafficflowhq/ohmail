/** A plain weekly rule needs no civil-date conversion: the weekday alone decides each day. */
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

describe("the weekly walk without civil conversion", () => {
  it("answers a weekly walk with no civilFromDays calls from expand.ts", () => {
    const walk = walkRule(parseRRule("FREQ=WEEKLY")!, wall(2026, 1, 5, 9, 0, 0), {
      dateOnly: false,
      to: wall(2026, 1, 25, 23, 0, 0),
      maxSteps: 10_000,
      maxPerPeriod: 20_000,
    });
    const spy = vi.spyOn(arith, "civilFromDays");
    const days = drain(walk).map((x) => x.day);
    const calls = spy.mock.calls.length;
    spy.mockRestore();
    expect(days).toEqual([5, 12, 19]);
    expect(walk.steps).toBe(24);
    expect(walk.stoppedBy).toBeNull();
    expect(calls).toBe(0);
  });

  it("still finds the numbered weekday of a monthly rule", () => {
    const walk = walkRule(parseRRule("FREQ=MONTHLY;BYDAY=2MO")!, wall(2026, 1, 12, 9, 0, 0), {
      dateOnly: false,
      to: wall(2026, 2, 28, 23, 0, 0),
      maxSteps: 10_000,
      maxPerPeriod: 20_000,
    });
    expect(drain(walk).map((x) => [x.month, x.day])).toEqual([
      [1, 12],
      [2, 9],
    ]);
  });
});
