/** @vitest-environment jsdom */
/**
 * HOME AND END FROM A FILTER MOVE THE CARET, NOT THE SELECTION: inside a text or
 * search field the caret keys belong to the field, so the menu only jumps to the
 * first or last row from a choice.
 */
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { menuKeys } from "../../src/base/Overlays/menu-keys.js";

afterEach(() => {
  document.body.innerHTML = "";
});

function World(type: string) {
  const box = document.createElement("div");
  box.setAttribute("role", "menu");
  const filter = document.createElement("input");
  filter.type = type;
  filter.value = "abc";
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
  box.append(filter, apple, birch);
  document.body.append(box);
  return { box, filter, apple, birch, click };
}

function press(box: HTMLElement, target: HTMLElement, key: string, shiftKey = false) {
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
    shiftKey,
    nativeEvent: new KeyboardEvent("keydown", { key, shiftKey }),
    preventDefault,
    stopPropagation,
  };
  menuKeys(e as unknown as ReactKeyboardEvent<HTMLDivElement>, false, vi.fn(), undefined);
  return { preventDefault, stopPropagation };
}

describe("caret edges in a text filter", () => {
  for (const type of ["text", "search"]) {
    it(`Home from a focused ${type} filter keeps focus and caret, without claiming the key`, () => {
      const { box, filter, click } = World(type);
      filter.focus();
      const home = press(box, filter, "Home");
      expect(document.activeElement).toBe(filter);
      expect(home.preventDefault).not.toHaveBeenCalled();
      expect(home.stopPropagation).toHaveBeenCalledTimes(1);
      expect(click).not.toHaveBeenCalled();
    });

    it(`shift-end from a focused ${type} filter behaves the same`, () => {
      const { box, filter, click } = World(type);
      filter.focus();
      const end = press(box, filter, "End", true);
      expect(document.activeElement).toBe(filter);
      expect(end.preventDefault).not.toHaveBeenCalled();
      expect(end.stopPropagation).toHaveBeenCalledTimes(1);
      expect(click).not.toHaveBeenCalled();
    });
  }

  it("arrows and Home and End from a choice still move focus and claim the key", () => {
    const { box, filter, apple, birch } = World("text");
    filter.focus();
    const down = press(box, filter, "ArrowDown");
    expect(document.activeElement).toBe(apple);
    expect(down.preventDefault).toHaveBeenCalledTimes(1);
    const end = press(box, apple, "End");
    expect(document.activeElement).toBe(birch);
    expect(end.preventDefault).toHaveBeenCalledTimes(1);
    const home = press(box, birch, "Home");
    expect(document.activeElement).toBe(apple);
    expect(home.preventDefault).toHaveBeenCalledTimes(1);
  });
});
