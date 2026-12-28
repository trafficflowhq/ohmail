/** @vitest-environment jsdom */
/**
 * A contact card with no menu rows: the card keys must not claim the press, so the
 * browser keeps scrolling the card at large text sizes.
 */
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { menuKeys } from "../src/base/Overlays/menu-keys.js";

afterEach(() => {
  document.body.innerHTML = "";
});

function Card() {
  const box = document.createElement("div");
  box.setAttribute("role", "dialog");
  box.tabIndex = -1;
  const para = document.createElement("p");
  para.textContent = "who this is";
  box.append(para);
  document.body.append(box);
  box.focus();
  return box;
}

function press(box: HTMLElement, key: string) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const e = {
    key,
    currentTarget: box,
    target: box,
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

describe("card keys with nothing to move to", () => {
  it.each(["ArrowDown", "Home", "End"])("%s leaves scrolling to the browser", (key) => {
    const box = Card();
    const { preventDefault, stopPropagation } = press(box, key);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(box);
  });

  it("arrow down still claims and moves once a menu item exists", () => {
    const box = Card();
    const item = document.createElement("button");
    item.setAttribute("role", "menuitem");
    box.append(item);
    const { preventDefault } = press(box, "ArrowDown");
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(item);
  });
});
