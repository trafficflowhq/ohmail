import { describe, expect, it } from "vitest";
import { justFinished, parseOperators } from "../../src/search/operators.js";

/**
 * Two joined phrases in one query keep both literal: a quote opens a span, the next one closes it, and
 * eligibility for a new opening span resets there.
 */
describe("two joined phrases stay literal", () => {
  it("two joined quoted phrases keep all words", () => {
    const typed = parseOperators('"bill"|"note is:unread ');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
    expect(typed.words).toBe('"bill"|"note is:unread');
    expect(justFinished('"bill"|"note is:unread ')).toBeNull();
  });

  it("a quoted phrase followed by another keeps all words", () => {
    const typed = parseOperators('"rot"&"blau from:Ma');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
    expect(typed.words).toBe('"rot"&"blau from:Ma');
    expect(justFinished('"rot"&"blau from:Ma ')).toBeNull();
  });

  it("an inch mark before a later operator still finds it", () => {
    expect(justFinished('5" screen is:unread ')).toEqual({
      key: "is",
      value: "unread",
      at: 10,
      end: 19,
    });
  });
});
