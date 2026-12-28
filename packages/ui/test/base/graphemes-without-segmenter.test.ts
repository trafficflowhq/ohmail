import { afterEach, expect, it, vi } from "vitest";
import { graphemesOf } from "../../src/base/graphemes.js";

afterEach(() => vi.unstubAllGlobals());

it("keeps an accent with its letter, and names where each one begins", () => {
  expect([...graphemesOf("e\u0301a")].map(({ index, segment }) => [index, segment])).toEqual([
    [0, "e\u0301"],
    [2, "a"],
  ]);
});

it("falls back to code points where the browser has no segmenter", () => {
  vi.stubGlobal("Intl", Object.create(Intl, { Segmenter: { value: undefined } }));
  expect([...graphemesOf("a\u{1f600}b")].map(({ index, segment }) => [index, segment])).toEqual([
    [0, "a"],
    [1, "\u{1f600}"],
    [3, "b"],
  ]);
});
