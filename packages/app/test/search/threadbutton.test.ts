/** @vitest-environment jsdom */
/**
 * Opening a letter whose hit row represents its conversation (the row's id is the matching letter, not the open one)
 * must still carry focus from the field onto that row: the row marked as the open one is the fallback, as when the
 * preview closes. With no such mark, focus stays where it was.
 */
import type { RefObject } from "react";
import { renderHook, cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useSearchResultFocus } from "../../src/search/result-focus.js";

interface World {
  readonly row: HTMLButtonElement;
  readonly box: HTMLInputElement;
  readonly scrollerRef: RefObject<HTMLElement | null>;
  readonly boxRef: RefObject<HTMLInputElement | null>;
}

function buildWorld(current: boolean): World {
  const scroller = document.createElement("div");
  const wrapper = document.createElement("div");
  wrapper.className = "sr-hit";
  wrapper.setAttribute("data-hit", "new");
  if (current) wrapper.setAttribute("aria-current", "true");
  const row = document.createElement("button");
  row.className = "oh-row-open";
  wrapper.append(row);
  scroller.append(wrapper);
  const box = document.createElement("input");
  document.body.append(scroller, box);
  return {
    row,
    box,
    scrollerRef: { current: scroller } as RefObject<HTMLElement | null>,
    boxRef: { current: box } as RefObject<HTMLInputElement | null>,
  };
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

it("carries focus to the row that represents the opened letter's conversation", () => {
  const world = buildWorld(true);
  const { rerender } = renderHook(
    (openId: string | null) => useSearchResultFocus(openId, true, world.scrollerRef, world.boxRef),
    { initialProps: null as string | null },
  );
  world.box.focus();
  rerender("old");
  expect(document.activeElement, "focus reaches the marked row").toBe(world.row);
});

it("leaves focus alone when no row represents the opened letter", () => {
  const world = buildWorld(false);
  const { rerender } = renderHook(
    (openId: string | null) => useSearchResultFocus(openId, true, world.scrollerRef, world.boxRef),
    { initialProps: null as string | null },
  );
  world.box.focus();
  rerender("old");
  expect(document.activeElement, "focus stays on the field").toBe(world.box);
});
