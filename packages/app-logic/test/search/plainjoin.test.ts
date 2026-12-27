import { describe, expect, it } from "vitest";
import { justFinished, parseOperators } from "../../src/search/operators.js";

/**
 * A join (pipe or ampersand) after a plain word also begins a new operand, so a quote that follows it
 * opens a literal span even though letters came before.
 */
describe("a join after a word keeps the filter inside the phrase", () => {
  it("a word, a pipe, then a phrase keep is:unread literal", () => {
    const typed = parseOperators('bill|"note is:unread ');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
    expect(typed.words).toBe('bill|"note is:unread');
    expect(justFinished('bill|"note is:unread ')).toBeNull();
  });

  it("a word, an ampersand, then a phrase keep from:Ma literal", () => {
    const typed = parseOperators('rot&"blau from:Ma');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
    expect(typed.words).toBe('rot&"blau from:Ma');
    expect(justFinished('rot&"blau from:Ma ')).toBeNull();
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
