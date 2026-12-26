import { describe, expect, it } from "vitest";
import { justFinished, parseOperators } from "../../src/search/operators.js";

/**
 * Words inside a quoted search stay words: a filter typed inside double quotes does not switch on before the closing
 * quote, nor once the span is closed.
 */
describe("quoted spans keep their words", () => {
  it("an open quote holds the words: nothing done, nothing open, no finished filter", () => {
    const typed = parseOperators('"status is:unread ');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
    expect(typed.words).toBe('"status is:unread');
    expect(justFinished('"status is:unread ')).toBeNull();
  });

  it("a closed quote keeps every word as typed, quotes included", () => {
    const typed = parseOperators('"status is:unread here"');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
    expect(typed.words).toBe('"status is:unread here"');
    expect(justFinished('"status is:unread here"')).toBeNull();
  });

  it("an unfinished person token inside an open quote stays words, not open", () => {
    const typed = parseOperators('"note from:al');
    expect(typed.open).toBeNull();
    expect(typed.done).toEqual([]);
    expect(typed.words).toBe('"note from:al');
  });

  it("a filter after a closed quote still finishes, at the place it was typed", () => {
    const text = '"note" is:unread ';
    expect(justFinished(text)).toEqual({ key: "is", value: "unread", at: 7, end: 16 });
    expect(parseOperators(text).done).toEqual([{ key: "is", value: "unread", at: 7, end: 16 }]);
  });

  it("keeps the filters after a mark inside a word", () => {
    expect(parseOperators('5" screen is:unread more').done.map((o) => o.value)).toEqual(["unread"]);
    expect(parseOperators('from:"anna" more').done).toHaveLength(1);
    expect(parseOperators('-"note is:unread here" more').done).toHaveLength(0);
  });
});
