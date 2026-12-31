/** @vitest-environment jsdom */
/**
 * Controls of the search list that live inside the results scroller but outside any result row — the sort button, the
 * retry press under the lines — keep the focus when the preview closes, as rows do.
 */
import type { RefObject } from "react";
import { renderHook, cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useSearchResultFocus } from "../../src/search/result-focus.js";

interface World {
  readonly sort: HTMLButtonElement;
  readonly row: HTMLButtonElement;
  readonly retry: HTMLButtonElement;
  readonly box: HTMLInputElement;
  readonly scrollerRef: RefObject<HTMLElement | null>;
  readonly boxRef: RefObject<HTMLInputElement | null>;
}

function buildWorld(): World {
  const scroller = document.createElement("div");
  const sortWrap = document.createElement("div");
  const sort = document.createElement("button");
  sortWrap.append(sort);
  const hit = document.createElement("div");
  hit.setAttribute("data-hit", "a");
  const row = document.createElement("button");
  row.className = "oh-row-open";
  hit.append(row);
  const retry = document.createElement("button");
  scroller.append(sortWrap, hit, retry);
  const box = document.createElement("input");
  document.body.append(scroller, box);
  return {
    sort,
    row,
    retry,
    box,
    scrollerRef: { current: scroller } as RefObject<HTMLElement | null>,
    boxRef: { current: box } as RefObject<HTMLInputElement | null>,
  };
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

it("keeps focus on the sort control when the preview closes", () => {
  const world = buildWorld();
  const { rerender } = renderHook(
    (openId: string | null) => useSearchResultFocus(openId, true, world.scrollerRef, world.boxRef),
    { initialProps: "a" as string | null },
  );
  world.sort.focus();
  rerender(null);
  expect(document.activeElement, "focus stays on the sort control").toBe(world.sort);
});

it("keeps focus on the retry control when the preview closes", () => {
  const world = buildWorld();
  const { rerender } = renderHook(
    (openId: string | null) => useSearchResultFocus(openId, true, world.scrollerRef, world.boxRef),
    { initialProps: "a" as string | null },
  );
  world.retry.focus();
  rerender(null);
  expect(document.activeElement, "focus stays on the retry control").toBe(world.retry);
});

it("still falls back to the open result row when focus left the scroller", () => {
  const world = buildWorld();
  const { rerender } = renderHook(
    (openId: string | null) => useSearchResultFocus(openId, true, world.scrollerRef, world.boxRef),
    { initialProps: "a" as string | null },
  );
  document.body.focus();
  rerender(null);
  expect(document.activeElement, "focus returns to the row of the open result").toBe(world.row);
});
