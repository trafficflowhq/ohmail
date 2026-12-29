/**
 * A search pasted with a folder path in quotes: `in:"Work/Client Files"` is one operator token, the spaces inside
 * kept and the quotes gone from the value.
 */

import { describe, expect, it } from "vitest";
import { justFinished, parseOperators, withoutOperator } from "../../src/search/operators.js";

describe("a folder path quoted inside an in: operator", () => {
  const path = `invoice in:"Work/Client Files" `;
  const entry = { key: "in", value: "Work/Client Files", at: 8, end: 30 };

  it("takes the quoted path with its inner spaces", () => {
    const parsed = parseOperators(path);
    expect(parsed.words).toBe("invoice");
    expect(parsed.open).toBeNull();
    expect(parsed.done).toEqual([entry]);
    expect(justFinished(path)).toEqual(entry);
    expect(withoutOperator(path, entry)).toBe("invoice ");
  });

  it("leaves the path open where the space is still missing", () => {
    const typed = `invoice in:"Work/Client Files"`;
    const parsed = parseOperators(typed);
    expect(parsed.done).toEqual([]);
    expect(parsed.open).toEqual(entry);
    expect(justFinished(typed)).toBeNull();
  });

  it("takes a short quoted name too", () => {
    const short = `invoice in:"Travel" `;
    const small = { key: "in", value: "Travel", at: 8, end: 19 };
    expect(parseOperators(short).done).toEqual([small]);
    expect(justFinished(short)).toEqual(small);
  });

  it("keeps an in: typed inside a quoted span as words", () => {
    const wrapped = `"invoice in:Travel" `;
    expect(parseOperators(wrapped).done).toEqual([]);
    expect(justFinished(wrapped)).toBeNull();
  });
});
