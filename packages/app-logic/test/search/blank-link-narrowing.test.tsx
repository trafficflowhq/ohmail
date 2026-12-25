/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NONE_PRESSED } from "../../src/search/facets.js";
import { narrowingFromLink, useSearchFilterLink } from "../../src/search/link.js";
import { NO_NARROWING, type SearchNarrowing } from "../../src/search/question.js";

const person: SearchNarrowing["person"] = { address: "p@example.test", name: null, dir: "to" };

it("keeps a person chosen alone on the link after a reload", () => {
  const initial = location.href;
  const depth = history.length;
  const read = () => Object.fromEntries(new URLSearchParams(location.search));
  const onRefine = vi.fn((words: Record<string, string>) => {
    history.replaceState(null, "", "?" + new URLSearchParams(words));
  });
  const input = { query: "", openId: null, onRefine };
  const { rerender, unmount } = renderHook(
    (narrowing: SearchNarrowing) =>
      useSearchFilterLink({ ...input, linkWords: read() }, NONE_PRESSED, narrowing),
    { initialProps: NO_NARROWING },
  );
  rerender({ ...NO_NARROWING, person });
  expect(narrowingFromLink(read()).person).toEqual(person);
  expect(history.length).toBe(depth);
  unmount();
  history.replaceState(null, "", initial);
});

it("keeps unread alone on the link after a reload", () => {
  const initial = location.href;
  const depth = history.length;
  const read = () => Object.fromEntries(new URLSearchParams(location.search));
  const onRefine = vi.fn((words: Record<string, string>) => {
    history.replaceState(null, "", "?" + new URLSearchParams(words));
  });
  const input = { query: "", openId: null, onRefine };
  const { rerender, unmount } = renderHook(
    (narrowing: SearchNarrowing) =>
      useSearchFilterLink({ ...input, linkWords: read() }, NONE_PRESSED, narrowing),
    { initialProps: NO_NARROWING },
  );
  rerender({ ...NO_NARROWING, unread: true });
  expect(narrowingFromLink(read()).unread).toBe(true);
  expect(history.length).toBe(depth);
  unmount();
  history.replaceState(null, "", initial);
});

it("clears person and unread from the link once the narrowing is gone, with no write on mount", () => {
  const initial = location.href;
  const depth = history.length;
  const read = () => Object.fromEntries(new URLSearchParams(location.search));
  const onRefine = vi.fn((words: Record<string, string>) => {
    history.replaceState(null, "", "?" + new URLSearchParams(words));
  });
  const input = { query: "", openId: null, onRefine };
  const { rerender, unmount } = renderHook(
    (narrowing: SearchNarrowing) =>
      useSearchFilterLink({ ...input, linkWords: read() }, NONE_PRESSED, narrowing),
    { initialProps: NO_NARROWING },
  );
  expect(onRefine).not.toHaveBeenCalled();
  rerender({ ...NO_NARROWING, person, unread: true });
  expect(narrowingFromLink(read()).person).toEqual(person);
  rerender(NO_NARROWING);
  const rest = narrowingFromLink(read());
  expect(rest.person).toBeNull();
  expect(rest.unread).toBe(false);
  expect(history.length).toBe(depth);
  unmount();
  history.replaceState(null, "", initial);
});
