/** @vitest-environment jsdom */
/**
 * Closing the preview keeps the keyboard on the filter header — the Unread press above the results — because the
 * whole list owns the focus, not only the results scroller.
 */
import type { RefObject } from "react";
import { renderHook, cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useSearchResultFocus } from "../../src/search/result-focus.js";

interface World {
  readonly unread: HTMLButtonElement;
  readonly row: HTMLButtonElement;
  readonly box: HTMLInputElement;
  readonly scrollerRef: RefObject<HTMLElement | null>;
  readonly boxRef: RefObject<HTMLInputElement | null>;
}

function buildWorld(): World {
  const list = document.createElement("div");
  list.setAttribute("data-filter-list", "");
  const stack = document.createElement("div");
  stack.setAttribute("data-filter-stack", "");
  const box = document.createElement("input");
  const unread = document.createElement("button");
  stack.append(box, unread);
  const scroller = document.createElement("div");
  scroller.className = "sr-scroll";
  const hit = document.createElement("div");
  hit.setAttribute("data-hit", "a");
  const row = document.createElement("button");
  row.className = "oh-row-open";
  hit.append(row);
  scroller.append(hit);
  list.append(stack, scroller);
  document.body.append(list);
  return {
    unread,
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

it("keeps focus on the Unread press when the preview closes", () => {
  const world = buildWorld();
  const { rerender } = renderHook(
    (openId: string | null) => useSearchResultFocus(openId, true, world.scrollerRef, world.boxRef),
    { initialProps: "a" as string | null },
  );
  world.unread.focus();
  rerender(null);
  expect(document.activeElement, "focus stays on the Unread press").toBe(world.unread);
});

it("still falls back to the open result row when focus left the list", () => {
  const world = buildWorld();
  const { rerender } = renderHook(
    (openId: string | null) => useSearchResultFocus(openId, true, world.scrollerRef, world.boxRef),
    { initialProps: "a" as string | null },
  );
  document.body.focus();
  rerender(null);
  expect(document.activeElement, "focus returns to the row of the open result").toBe(world.row);
});
