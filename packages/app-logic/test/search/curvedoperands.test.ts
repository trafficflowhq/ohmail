/**
 * SMART QUOTES: German „ … “ and English “ … ” pair the way the ASCII quote does, so an operator typed inside one
 * stays words, and a filter typed after a closed pair still finishes as usual.
 */

import { describe, expect, it } from "vitest";
import { justFinished, parseOperators } from "../../src/search/operators.js";

describe("curved quotes pair with their own closer", () => {
  it("keeps an unclosed German span as words and offers no filter", () => {
    const text = `„Status is:unread `;
    const parsed = parseOperators(text);
    expect(parsed.words).toBe(`„Status is:unread`);
    expect(parsed.done).toEqual([]);
    expect(parsed.open).toBeNull();
    expect(justFinished(text)).toBeNull();
  });

  it("keeps a half-typed English span as words", () => {
    const text = `“reply from:jo`;
    const parsed = parseOperators(text);
    expect(parsed.words).toBe(text);
    expect(parsed.done).toEqual([]);
    expect(parsed.open).toBeNull();
    expect(justFinished(text)).toBeNull();
  });

  it("takes the filter finished after a closed German pair", () => {
    const text = `„Status“ is:unread `;
    const entry = { key: "is", value: "unread", at: 9, end: 18 };
    const parsed = parseOperators(text);
    expect(parsed.words).toBe(`„Status“`);
    expect(parsed.open).toBeNull();
    expect(parsed.done).toEqual([entry]);
    expect(justFinished(text)).toEqual(entry);
  });
});
