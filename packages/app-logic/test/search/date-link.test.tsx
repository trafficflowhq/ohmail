/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { NONE_PRESSED } from "../../src/search/facets.js";
import { narrowingFromLink, useSearchFilterLink } from "../../src/search/link.js";
import type { SearchNarrowing } from "../../src/search/question.js";

it("restores dates after reloading a blank Search without adding to Back", () => {
  const initial = location.href;
  const depth = history.length;
  const read = () => Object.fromEntries(new URLSearchParams(location.search));
  const input = {
    query: "",
    openId: null,
    onRefine(words: Record<string, string>) {
      history.replaceState(null, "", "?" + new URLSearchParams(words));
    },
  };
  const { rerender, unmount } = renderHook(
    (date: SearchNarrowing["date"]) =>
      useSearchFilterLink({ ...input, linkWords: read() }, NONE_PRESSED, { ...narrowingFromLink({}), date }),
    { initialProps: null as SearchNarrowing["date"] },
  );
  const from = "2024-03-01",
    to = "2024-03-20";
  for (const date of [{ from, to: null }, { from, to }, { from: null, to }, null]) {
    rerender(date);
    expect(narrowingFromLink(read()).date).toEqual(date);
    expect(history.length).toBe(depth);
  }
  unmount();
  history.replaceState(null, "", initial);
});
