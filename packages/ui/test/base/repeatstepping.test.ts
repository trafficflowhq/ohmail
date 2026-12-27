/** @vitest-environment jsdom */
/**
 * NUMBER FIELDS AND NATIVE SELECTS OWN THE FOUR NAVIGATION KEYS: inside a number
 * input, a time or date field or a native select, arrows, Home and End belong to
 * the control itself — even in a dialog menu with rows.
 */
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { menuKeys } from "../../src/base/Overlays/menu-keys.js";

afterEach(() => {
  document.body.innerHTML = "";
});

function World() {
  const box = document.createElement("div");
  box.setAttribute("role", "menu");
  const count = document.createElement("input");
  count.type = "number";
  const picker = document.createElement("select");
  for (const label of ["daily", "weekly"]) {
    const option = document.createElement("option");
    option.textContent = label;
    picker.append(option);
  }
  const filter = document.createElement("input");
  filter.type = "text";
  const choice = (name: string) => {
    const row = document.createElement("button");
    row.setAttribute("role", "menuitem");
    row.textContent = name;
    return row;
  };
  const apple = choice("apple");
  const birch = choice("birch");
  box.append(count, picker, filter, apple, birch);
  document.body.append(box);
  return { box, count, picker, filter, apple };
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
  menuKeys(e as unknown as ReactKeyboardEvent<HTMLDivElement>, true, vi.fn(), undefined);
  return { preventDefault, stopPropagation };
}

describe("keys owned by native controls inside a dialog menu", () => {
  it("down from a focused number field stays with the field", () => {
    const { box, count } = World();
    count.focus();
    const down = press(box, count, "ArrowDown");
    expect(document.activeElement).toBe(count);
    expect(down.preventDefault).not.toHaveBeenCalled();
    expect(down.stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("down and Home from a focused select stay with the select", () => {
    const { box, picker } = World();
    picker.focus();
    for (const key of ["ArrowDown", "Home"]) {
      const held = press(box, picker, key);
      expect(document.activeElement).toBe(picker);
      expect(held.preventDefault).not.toHaveBeenCalled();
      expect(held.stopPropagation).toHaveBeenCalledTimes(1);
    }
  });

  it("down from a text field still reaches the row and claims the key", () => {
    const { box, filter, apple } = World();
    filter.focus();
    const down = press(box, filter, "ArrowDown");
    expect(document.activeElement).toBe(apple);
    expect(down.preventDefault).toHaveBeenCalledTimes(1);
  });
});
