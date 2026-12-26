import { describe, expect, it } from "vitest";
import { justFinished, parseOperators } from "../../src/search/operators.js";

/**
 * A minus among the opening parens still excludes the phrase: filters typed inside `(-"...` stay words, while a
 * filter after the closed phrase still finishes at the place it was typed.
 */
describe("a minus among the parens keeps the phrase's filters off", () => {
  it("the open phrase keeps every word as words", () => {
    const typed = parseOperators('(-"note is:unread now")');
    expect(typed.words).toBe('(-"note is:unread now")');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
  });

  it("an unfinished phrase keeps its filter as words too", () => {
    const typed = parseOperators('((-"Wort has:file ');
    expect(typed.words).toBe('((-"Wort has:file');
    expect(typed.done).toEqual([]);
    expect(typed.open).toBeNull();
    expect(justFinished('((-"Wort has:file ')).toBeNull();
  });

  it("the filter after the closed phrase still finishes, at the place it was typed", () => {
    const text = '-("note is:unread now") from:Max ';
    expect(justFinished(text)).toEqual({ key: "from", value: "Max", at: 24, end: 32 });
    expect(parseOperators(text).done).toEqual([{ key: "from", value: "Max", at: 24, end: 32 }]);
  });
});
