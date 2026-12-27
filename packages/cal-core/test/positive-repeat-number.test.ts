/**
 * A calendar may write COUNT or INTERVAL with one leading plus and padded zeroes for width;
 * those change no value, so a weekly series keeps its repeat instead of dropping to no repeat.
 */
import { describe, expect, it } from "vitest";
import { formatRRule, parseRRule } from "../src/recur/rrule.js";

describe("weekly rules with signed repeat numbers", () => {
  it("reads a padded, plus-prefixed count and writes it back plain", () => {
    const rule = parseRRule("FREQ=WEEKLY;COUNT=+0003");
    expect(rule).not.toBeNull();
    expect(formatRRule(rule!)).toBe("FREQ=WEEKLY;COUNT=3");
  });

  it("reads a padded, plus-prefixed interval and writes it back plain", () => {
    const rule = parseRRule("FREQ=WEEKLY;INTERVAL=+2");
    expect(rule).not.toBeNull();
    expect(formatRRule(rule!)).toBe("FREQ=WEEKLY;INTERVAL=2");
  });

  it("still refuses a signed count of zero", () => {
    expect(parseRRule("FREQ=WEEKLY;COUNT=+0")).toBeNull();
  });

  it("still refuses a minus", () => {
    expect(parseRRule("FREQ=WEEKLY;COUNT=-3")).toBeNull();
  });

  it("still refuses a second sign", () => {
    expect(parseRRule("FREQ=WEEKLY;INTERVAL=+-2")).toBeNull();
  });

  it("still refuses internal whitespace", () => {
    expect(parseRRule("FREQ=WEEKLY;COUNT=3 4")).toBeNull();
  });
});
