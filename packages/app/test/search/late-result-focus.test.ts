/** @vitest-environment jsdom */
/**
 * An opened search result can reach the list a render late — the row of an older letter arrives after the press that
 * opened it. When the row lands the focus follows it to the row; a press before the row, a focus already sitting
 * elsewhere, results that do not stand beside, or a dialog owning the page each keep the focus where it is.
 */
import type { RefObject } from "react";
import { renderHook, cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useSearchResultFocus } from "../../src/search/result-focus.js";

interface World {
  readonly scroller: HTMLDivElement;
  readonly outside: HTMLButtonElement;
  readonly scrollerRef: RefObject<HTMLElement | null>;
  readonly boxRef: RefObject<HTMLInputElement | null>;
}

function buildWorld(): World {
  const scroller = document.createElement("div");
  const outside = document.createElement("button");
  const box = document.createElement("input");
  document.body.append(scroller, outside, box);
  return {
    scroller,
    outside,
    scrollerRef: { current: scroller } as RefObject<HTMLElement | null>,
    boxRef: { current: box } as RefObject<HTMLInputElement | null>,
  };
}

function landRow(world: World, hit: string): HTMLButtonElement {
  const wrapper = document.createElement("div");
  wrapper.setAttribute("data-hit", hit);
  const button = document.createElement("button");
  button.className = "oh-row-open";
  wrapper.append(button);
  world.scroller.append(wrapper);
  return button;
}

function open(world: World, id: string | null, beside = true) {
  return renderHook(
    (openId: string | null) => useSearchResultFocus(openId, beside, world.scrollerRef, world.boxRef),
    { initialProps: id },
  );
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

it("takes the focus when the opened letter's row arrives late", () => {
  const world = buildWorld();
  const { rerender } = open(world, "a");
  expect(document.activeElement, "the focus starts on the page").toBe(document.body);
  const row = landRow(world, "a");
  rerender("a");
  expect(document.activeElement, "the late row takes the focus").toBe(row);
});

it("leaves the page holding the focus when a press beat the row", () => {
  const world = buildWorld();
  const { rerender } = open(world, "a");
  document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  landRow(world, "a");
  rerender("a");
  expect(document.activeElement, "the press cancels the owed row").toBe(document.body);
});

it("lets a focus elsewhere keep itself and stay after the blur", () => {
  const world = buildWorld();
  const { rerender } = open(world, "a");
  world.outside.focus();
  landRow(world, "a");
  rerender("a");
  expect(document.activeElement, "the button keeps the focus").toBe(world.outside);
  world.outside.blur();
  rerender("a");
  expect(document.activeElement, "the row does not take the focus after the blur").toBe(document.body);
});

it("never takes the focus when the results do not stand beside", () => {
  const world = buildWorld();
  const { rerender } = open(world, "a", false);
  landRow(world, "a");
  rerender("a");
  expect(document.activeElement, "the focus stays on the page").toBe(document.body);
});

it("takes the focus when the newly opened letter's row arrives late", () => {
  const world = buildWorld();
  const { rerender } = open(world, "a");
  rerender("c");
  const row = landRow(world, "c");
  rerender("c");
  expect(document.activeElement, "the new letter's row takes the focus").toBe(row);
});

it.each([
  ["a field focused and left again", (world: World) => (world.outside.focus(), world.outside.blur())],
  ["a button focused and gone", (world: World) => (world.outside.focus(), world.outside.remove())],
  ["a key", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }))],
])("leaves the page alone after %s, all before the next render", (_what, use) => {
  const world = buildWorld();
  const { rerender } = open(world, "a");
  use(world);
  landRow(world, "a");
  rerender("a");
  expect(document.activeElement).toBe(document.body);
});

/** A dialog over the page, holding a button. */
function openDialog(): { readonly dialog: HTMLElement; readonly button: HTMLButtonElement } {
  const dialog = document.createElement("section");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  const button = document.createElement("button");
  dialog.append(button);
  document.body.append(dialog);
  return { dialog, button };
}

it.each([
  ["that never held the focus", () => undefined],
  ["that held the focus", (button: HTMLButtonElement) => button.focus()],
  [
    "closed by a key and a press in it",
    (button: HTMLButtonElement) => {
      button.focus();
      button.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      button.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    },
  ],
])("waits for a dialog %s, and the row may come before or after it leaves", (_what, use) => {
  for (const first of [true, false]) {
    const world = buildWorld();
    const { dialog, button } = openDialog();
    const { rerender, unmount } = open(world, "a");
    use(button);
    rerender("a");
    let row = first ? landRow(world, "a") : null;
    rerender("a");
    expect(document.activeElement, "the row does not take it from the dialog").not.toBe(row);
    dialog.remove();
    row ??= landRow(world, "a");
    rerender("a");
    expect(document.activeElement, "the row takes the focus once the dialog is gone").toBe(row);
    unmount();
    document.body.replaceChildren();
  }
});
