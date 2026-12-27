import { describe, expect, it } from "vitest";
import { justFinished, parseOperators } from "../../src/search/operators.js";

/**
 * The store grammar `!&|()<:` separates operands: after letters inside a token the separator still starts a fresh
 * operand, so the quote after it opens a new span and a filter typed within stays words.
 */
describe("a store separator after letters still lets a quote open", () => {
  it("a paren after a word lets the quote open, the rest stays words", () => {
    const typed = parseOperators('invoice("note is:unread ');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
    expect(typed.words).toBe('invoice("note is:unread');
    expect(justFinished('invoice("note is:unread ')).toBeNull();
  });

  it("a colon after letters lets the quote open, the tail is no filter", () => {
    const typed = parseOperators('Re:"Hallo from:Ma');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
    expect(typed.words).toBe('Re:"Hallo from:Ma');
  });

  it("an inch mark after a letter still lets a later filter finish", () => {
    expect(justFinished('5" screen is:unread ')).toEqual({ key: "is", value: "unread", at: 10, end: 19 });
  });
});
