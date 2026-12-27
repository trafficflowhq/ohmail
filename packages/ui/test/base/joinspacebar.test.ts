/** @vitest-environment jsdom */
/**
 * SPACE ON A LINK MENU ITEM: the join row of a meeting menu is an anchor, not a
 * button. Plain space must click it once (no repeat, no page scroll) and enter
 * stays with the browser.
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
  const link = document.createElement("a");
  link.setAttribute("role", "menuitem");
  link.setAttribute("href", "#");
  link.textContent = "join";
  const click = vi.fn();
  link.addEventListener("click", (event) => {
    event.preventDefault();
    click();
  });
  box.append(link);
  document.body.append(box);
  link.focus();
  return { box, link, click };
}

function press(box: HTMLElement, target: HTMLElement, key: string, repeat: boolean) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const e = {
    key,
    currentTarget: box,
    target,
    repeat,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    nativeEvent: new KeyboardEvent("keydown", { key, repeat }),
    preventDefault,
    stopPropagation,
  };
  menuKeys(e as unknown as ReactKeyboardEvent<HTMLDivElement>, false, vi.fn(), undefined);
  return { preventDefault, stopPropagation };
}

describe("space on a link menu item", () => {
  it("clicks a focused link menu item once with space and cancels the default of every press", () => {
    const { box, link, click } = World();
    const first = press(box, link, " ", false);
    const again = press(box, link, " ", true);
    expect(first.preventDefault).toHaveBeenCalledTimes(1);
    expect(again.preventDefault).toHaveBeenCalledTimes(1);
    expect(first.stopPropagation).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("leaves enter on the browser: no synthetic click and no claim", () => {
    const { box, link, click } = World();
    const enter = press(box, link, "Enter", false);
    expect(click).not.toHaveBeenCalled();
    expect(enter.preventDefault).not.toHaveBeenCalled();
    expect(enter.stopPropagation).not.toHaveBeenCalled();
  });
});
