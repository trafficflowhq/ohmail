import { describe, expect, it } from "vitest";
import { justFinished, parseOperators } from "../../src/search/operators.js";

/**
 * A phrase opened after an opening paren keeps its words words: a filter typed inside `("...` does not switch on
 * while the phrase is still open, and a minus before the paren only excludes the phrase.
 */
describe("a paren keeps the phrase's filters off", () => {
  it("an open paren phrase keeps the unfinished filter words, not open", () => {
    const typed = parseOperators('("note is:unread ');
    expect(typed.words).toBe('("note is:unread');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
    expect(justFinished('("note is:unread ')).toBeNull();
  });

  it("a minus before the paren still keeps the phrase's words as words", () => {
    const typed = parseOperators('-("note from:al');
    expect(typed.words).toBe('-("note from:al');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
  });

  it("the filter after a closed paren phrase still finishes, at the place it was typed", () => {
    const text = '("note here") is:unread ';
    expect(justFinished(text)).toEqual({ key: "is", value: "unread", at: 14, end: 23 });
    expect(parseOperators(text).done).toEqual([{ key: "is", value: "unread", at: 14, end: 23 }]);
  });
});
