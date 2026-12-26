/**
 * A repeat rule whose count or interval was written padded with leading zeroes keeps its usable rule:
 * an imported series must not lose its repeat to digits a calendar wrote for width.
 */
import { describe, expect, it } from "vitest";
import { formatRRule, parseRRule } from "../src/recur/rrule.js";

describe("weekly repeats padded with leading zeroes", () => {
  it("reads a padded count and writes it back as the plain number", () => {
    const rule = parseRRule("FREQ=WEEKLY;COUNT=00000003");
    expect(rule).not.toBeNull();
    expect(formatRRule(rule!)).toBe("FREQ=WEEKLY;COUNT=3");
  });

  it("reads a padded interval and writes it back as the plain number", () => {
    const rule = parseRRule("FREQ=WEEKLY;INTERVAL=00000002");
    expect(rule).not.toBeNull();
    expect(formatRRule(rule!)).toBe("FREQ=WEEKLY;INTERVAL=2");
  });

  it("still refuses a padded number too long for the reader", () => {
    expect(parseRRule("FREQ=WEEKLY;COUNT=01000001")).toBeNull();
  });
});
