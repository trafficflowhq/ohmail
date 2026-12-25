/** @vitest-environment jsdom */
/**
 * ARROW UP FROM THE FILTER REACHES THE LAST CHOICE, NOT THE SECOND: with no row
 * focused the start index is -1, and wrapping one step up from there must land on
 * the last enabled choice, the way the End key does; down still wraps to the first.
 */
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { menuKeys } from "../src/base/Overlays/menu-keys.js";

afterEach(() => {
  document.body.innerHTML = "";
});

function World() {
  const box = document.createElement("div");
  box.setAttribute("role", "menu");
  const filter = document.createElement("input");
  const click = vi.fn();
  const choice = (name: string) => {
    const row = document.createElement("button");
    row.setAttribute("role", "menuitem");
    row.textContent = name;
    row.addEventListener("click", click);
    return row;
  };
  const apple = choice("apple");
  const birch = choice("birch");
  const dune = choice("dune");
  const hidden = choice("hidden one");
  hidden.style.display = "none";
  const off = choice("off one");
  off.disabled = true;
  box.append(filter, apple, birch, dune, hidden, off);
  document.body.append(box);
  return { box, filter, apple, birch, dune, click };
}

function press(box: HTMLElement, target: HTMLElement, key: string) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const e = {
    key,
    currentTarget: box,
    target,
    repeat: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    nativeEvent: new KeyboardEvent("keydown", { key }),
    preventDefault,
    stopPropagation,
  };
  menuKeys(e as unknown as ReactKeyboardEvent<HTMLDivElement>, false, vi.fn(), undefined);
  return { preventDefault, stopPropagation };
}

describe("arrow keys from the move search field", () => {
  it("up reaches the last enabled choice and down the first, past the disabled and hidden ones", () => {
    const { box, filter, dune, apple, click } = World();
    filter.focus();
    const up = press(box, filter, "ArrowUp");
    expect(document.activeElement).toBe(dune);
    expect(up.preventDefault).toHaveBeenCalledTimes(1);
    expect(up.stopPropagation).toHaveBeenCalledTimes(1);
    expect(click).not.toHaveBeenCalled();
    filter.focus();
    press(box, filter, "ArrowDown");
    expect(document.activeElement).toBe(apple);
    expect(click).not.toHaveBeenCalled();
  });

  it("up from the first choice wraps to the last", () => {
    const { box, apple, dune } = World();
    apple.focus();
    press(box, apple, "ArrowUp");
    expect(document.activeElement).toBe(dune);
  });

  it("down from the last choice wraps to the first, and up steps one back", () => {
    const { box, dune, apple, birch } = World();
    dune.focus();
    press(box, dune, "ArrowDown");
    expect(document.activeElement).toBe(apple);
    dune.focus();
    press(box, dune, "ArrowUp");
    expect(document.activeElement).toBe(birch);
  });

  it("with no enabled choice the keys stay in the filter and nothing activates", () => {
    const { box, filter, click } = World();
    for (const row of [...box.querySelectorAll<HTMLElement>('[role="menuitem"]')]) row.remove();
    filter.focus();
    const up = press(box, filter, "ArrowUp");
    expect(document.activeElement).toBe(filter);
    expect(click).not.toHaveBeenCalled();
    expect(up.preventDefault).toHaveBeenCalledTimes(1);
  });
});
