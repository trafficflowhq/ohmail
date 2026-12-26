/**
 * A calendar may pad a weekday ordinal or a month day with leading zeroes for width; those zeroes
 * change no value, so a monthly series keeps its repeat instead of dropping to no repeat.
 */
import { describe, expect, it } from "vitest";
import { formatRRule, parseRRule } from "../src/recur/rrule.js";

describe("monthly rules with padded list members", () => {
  it("reads a padded weekday ordinal and writes it back plain, deduplicated", () => {
    const rule = parseRRule("FREQ=MONTHLY;BYDAY=001MO,1MO");
    expect(rule).not.toBeNull();
    expect(formatRRule(rule!)).toBe("FREQ=MONTHLY;BYDAY=1MO");
  });

  it("reads a padded negative month day and writes it back plain", () => {
    const rule = parseRRule("FREQ=MONTHLY;BYMONTHDAY=-0001");
    expect(rule).not.toBeNull();
    expect(formatRRule(rule!)).toBe("FREQ=MONTHLY;BYMONTHDAY=-1");
  });

  it("still refuses a padded weekday ordinal of zero", () => {
    expect(parseRRule("FREQ=MONTHLY;BYDAY=000MO")).toBeNull();
  });
});
