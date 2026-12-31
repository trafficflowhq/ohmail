/** @vitest-environment jsdom */
/**
 * Closing a search preview with Back keeps keyboard focus where it is while a dialog owns the page: the result-focus
 * rule skips its work instead of pulling focus behind the dialog, and once no dialog is on screen the ordinary
 * fallback — focus returns to the row of the result that was open — still holds.
 */
import type { RefObject } from "react";
import { renderHook, cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useSearchResultFocus } from "../../src/search/result-focus.js";

interface World {
  readonly result: HTMLButtonElement;
  readonly box: HTMLInputElement;
  readonly help: HTMLButtonElement;
  readonly dialog: HTMLElement;
  readonly scrollerRef: RefObject<HTMLElement | null>;
  readonly boxRef: RefObject<HTMLInputElement | null>;
}

function buildWorld(): World {
  const scroller = document.createElement("div");
  const hit = document.createElement("div");
  hit.setAttribute("data-hit", "a");
  const result = document.createElement("button");
  result.className = "oh-row-open";
  hit.append(result);
  scroller.append(hit);
  const box = document.createElement("input");
  const dialog = document.createElement("section");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  const help = document.createElement("button");
  dialog.append(help);
  document.body.append(scroller, box, dialog);
  return {
    result,
    box,
    help,
    dialog,
    scrollerRef: { current: scroller } as RefObject<HTMLElement | null>,
    boxRef: { current: box } as RefObject<HTMLInputElement | null>,
  };
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

it("holds focus on the dialog's button when the preview closes under a modal", () => {
  const world = buildWorld();
  const { rerender } = renderHook(
    (openId: string | null) => useSearchResultFocus(openId, true, world.scrollerRef, world.boxRef),
    { initialProps: "a" as string | null },
  );
  world.help.focus();
  rerender(null);
  expect(document.activeElement, "focus stays on the Help button").toBe(world.help);
  world.dialog.hidden = true;
  rerender(null);
  expect(document.activeElement, "hiding the dialog starts no delayed jump").toBe(world.help);
});

it("still returns focus to the result when no dialog is on screen", () => {
  const world = buildWorld();
  world.dialog.hidden = true;
  const { rerender } = renderHook(
    (openId: string | null) => useSearchResultFocus(openId, true, world.scrollerRef, world.boxRef),
    { initialProps: "a" as string | null },
  );
  document.body.focus();
  rerender(null);
  expect(document.activeElement, "focus lands on the result row").toBe(world.result);
});
