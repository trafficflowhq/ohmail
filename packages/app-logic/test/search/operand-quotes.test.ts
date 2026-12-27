import { describe, expect, it } from "vitest";
import { justFinished, parseOperators } from "../../src/search/operators.js";

/**
 * The store allows a run of marks and dashes before a quoted operand: the quote still opens the phrase,
 * so a filter typed inside stays words, while an inch mark inside a word changes nothing.
 */
describe("marks and dashes before a quote keep the phrase literal", () => {
  it("a run of dashes before the quote keeps every word, nothing done", () => {
    const typed = parseOperators('--"note is:unread ');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
    expect(typed.words).toBe('--"note is:unread');
    expect(justFinished('--"note is:unread ')).toBeNull();
  });

  it("opening marks before the quote keep every word", () => {
    const typed = parseOperators('!("Wort from:Max');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
    expect(typed.words).toBe('!("Wort from:Max');
  });

  it("an inch mark inside a word still leaves a later filter working", () => {
    const op = justFinished('5" screen is:unread ');
    expect(op).toEqual({ key: "is", value: "unread", at: 10, end: 19 });
  });
});
