/**
 * An end date in UNTIL written with extended ISO separators (dashes between the parts of the date,
 * colons between the clock's) is read, not refused: an imported weekly repeat keeps its usable end.
 */
import { describe, expect, it } from "vitest";
import { formatRRule, parseRRule } from "../src/recur/rrule.js";

describe("weekly repeats with extended end dates", () => {
  it("reads a dashed end date and writes it back compact", () => {
    const rule = parseRRule("FREQ=WEEKLY;UNTIL=2026-12-28");
    expect(rule).not.toBeNull();
    expect(formatRRule(rule!)).toBe("FREQ=WEEKLY;UNTIL=20261228");
  });

  it("reads a dashed end date-time with an offset and writes the instant back compact", () => {
    const rule = parseRRule("FREQ=WEEKLY;UNTIL=2026-12-28T10:30:00+01:00");
    expect(rule).not.toBeNull();
    expect(formatRRule(rule!)).toBe("FREQ=WEEKLY;UNTIL=20261228T093000Z");
  });

  it("keeps an already compact end date-time unchanged on round trip", () => {
    const rule = parseRRule("FREQ=WEEKLY;UNTIL=20261228T093000Z");
    expect(rule).not.toBeNull();
    expect(formatRRule(rule!)).toBe("FREQ=WEEKLY;UNTIL=20261228T093000Z");
  });
});
