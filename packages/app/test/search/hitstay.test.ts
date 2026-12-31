/** @vitest-environment jsdom */
/**
 * When the preview closes with Back, focus stays on a live search result even when that result is not the one that
 * was open — Tab may have moved it to another row, and the row's own action buttons count too. Only when focus sits
 * outside the results (the page itself, say) does the fallback carry it back to the row that was open.
 */
import type { RefObject } from "react";
import { renderHook, cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useSearchResultFocus } from "../../src/search/result-focus.js";

interface World {
  readonly firstRow: HTMLButtonElement;
  readonly secondRow: HTMLButtonElement;
  readonly box: HTMLInputElement;
  readonly scrollerRef: RefObject<HTMLElement | null>;
  readonly boxRef: RefObject<HTMLInputElement | null>;
}

function hitRow(hit: string, action = false): [HTMLDivElement, HTMLButtonElement] {
  const wrapper = document.createElement("div");
  wrapper.setAttribute("data-hit", hit);
  const button = document.createElement("button");
  button.className = "oh-row-open";
  if (action) {
    const label = document.createElement("span");
    label.textContent = "Pin";
    button.append(label);
  }
  wrapper.append(button);
  return [wrapper, button];
}

function buildWorld(): World {
  const scroller = document.createElement("div");
  const [firstHit, firstRow] = hitRow("a");
  const [secondHit, secondRow] = hitRow("b", true);
  scroller.append(firstHit, secondHit);
  const box = document.createElement("input");
  document.body.append(scroller, box);
  return {
    firstRow,
    secondRow,
    box,
    scrollerRef: { current: scroller } as RefObject<HTMLElement | null>,
    boxRef: { current: box } as RefObject<HTMLInputElement | null>,
  };
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

it("keeps focus on another result row when the preview closes", () => {
  const world = buildWorld();
  const { rerender } = renderHook(
    (openId: string | null) => useSearchResultFocus(openId, true, world.scrollerRef, world.boxRef),
    { initialProps: "a" as string | null },
  );
  world.secondRow.focus();
  rerender(null);
  expect(document.activeElement, "focus stays on the row focus moved to").toBe(world.secondRow);
});

it("falls back to the row of the result that was open when focus left the list", () => {
  const world = buildWorld();
  const { rerender } = renderHook(
    (openId: string | null) => useSearchResultFocus(openId, true, world.scrollerRef, world.boxRef),
    { initialProps: "a" as string | null },
  );
  document.body.focus();
  rerender(null);
  expect(document.activeElement, "focus returns to the row of the open result").toBe(world.firstRow);
});
