/**
 * A yearly rule that names week numbers: the period is the week year, so a week that straddles the
 * turn of the year (its week one begins the Monday of late December) is found in every week year,
 * whether or not it holds a Monday of the calendar year itself.
 */
import { describe, expect, it } from "vitest";
import { walkRule } from "../src/recur/expand.js";
import { parseRRule } from "../src/recur/rrule.js";
import { wall, type Wall } from "../src/time/types.js";

const w = (compact: string): Wall =>
  wall(
    Number(compact.slice(0, 4)),
    Number(compact.slice(4, 6)),
    Number(compact.slice(6, 8)),
    Number(compact.slice(9, 11) || 0),
    Number(compact.slice(11, 13) || 0),
    Number(compact.slice(13, 15) || 0),
  );
const stamp = (x: Wall): string =>
  `${x.year}-${String(x.month).padStart(2, "0")}-${String(x.day).padStart(2, "0")}T${String(x.hour).padStart(2, "0")}:${String(x.minute).padStart(2, "0")}:${String(x.second).padStart(2, "0")}`;

/** The first `n` clock readings of a rule, as `2026-01-31T12:00:00`. */
function walls(
  ruleText: string,
  start: string,
  n: number,
  options: { dateOnly?: boolean; from?: string; to?: string; maxSteps?: number } = {},
): string[] {
  const walk = walkRule(parseRRule(ruleText)!, w(start), {
    dateOnly: options.dateOnly ?? false,
    maxSteps: options.maxSteps ?? 1_000_000,
    maxPerPeriod: 20_000,
    ...(options.from ? { from: w(options.from) } : {}),
    ...(options.to ? { to: w(options.to) } : {}),
  });
  const out: string[] = [];
  for (let x = walk.next(); x !== null && out.length < n; x = walk.next()) out.push(stamp(x));
  return out;
}

describe("a yearly rule with week numbers keeps every week year", () => {
  it("holds every other first Monday, even the Monday that is a late December day", () => {
    // Mondays of week one by week years: 2023-01-02, 2024-12-30, 2027-01-04, 2029-01-01, every other one from January 2023.
    expect(walls("FREQ=YEARLY;INTERVAL=2;BYWEEKNO=1;BYDAY=MO;COUNT=4", "20230102T090000", 4)).toEqual([
      "2023-01-02T09:00:00",
      "2024-12-30T09:00:00",
      "2027-01-04T09:00:00",
      "2029-01-01T09:00:00",
    ]);
  });

  it("takes the first Monday of each week year by place, and still finds week twenty in every year", () => {
    // The first Monday of week one of week years 2023, 2024, 2025 and 2026: the last two begin in December.
    expect(walls("FREQ=YEARLY;BYSETPOS=1;BYWEEKNO=1;BYDAY=MO;COUNT=4", "20230102T090000", 4)).toEqual([
      "2023-01-02T09:00:00",
      "2024-01-01T09:00:00",
      "2024-12-30T09:00:00",
      "2025-12-29T09:00:00",
    ]);
    // Control: a week well inside the year, every other week year.
    expect(walls("FREQ=YEARLY;INTERVAL=2;BYWEEKNO=20;BYDAY=MO;COUNT=4", "20230515T090000", 4)).toEqual([
      "2023-05-15T09:00:00",
      "2025-05-12T09:00:00",
      "2027-05-17T09:00:00",
      "2029-05-14T09:00:00",
    ]);
  });
});
