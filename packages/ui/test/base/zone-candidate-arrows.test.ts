/** @vitest-environment jsdom */
/**
 * ARROW KEYS WHILE A WORD IS BEING COMPOSED: the filter of the zone picker must
 * keep the keys for the input method. Down from the filter must not jump to the
 * UTC choice while a composition is open, nor while the browser reports the
 * method's own key (keyCode 229). A plain arrow still moves and claims the key.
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
  const filter = document.createElement("input");
  filter.type = "text";
  const choice = document.createElement("button");
  choice.setAttribute("role", "menuitem");
  choice.textContent = "UTC";
  box.append(filter, choice);
  document.body.append(box);
  return { box, filter, choice };
}

function press(box: HTMLElement, target: HTMLElement, key: string, flags: Record<string, number | boolean>) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const nativeEvent = new KeyboardEvent("keydown", { key, ...flags });
  const e = {
    key,
    currentTarget: box,
    target,
    repeat: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    nativeEvent,
    preventDefault,
    stopPropagation,
  };
  menuKeys(e as unknown as ReactKeyboardEvent<HTMLDivElement>, true, vi.fn(), undefined);
  return { preventDefault, stopPropagation };
}

describe("arrow keys from the zone filter while a word is being composed", () => {
  it("a composing key leaves the choice alone: focus stays, the key is not prevented", () => {
    const { box, filter, choice } = World();
    filter.focus();
    const result = press(box, filter, "ArrowDown", { isComposing: true });
    expect(document.activeElement).toBe(filter);
    expect(document.activeElement).not.toBe(choice);
    expect(result.preventDefault).not.toHaveBeenCalled();
  });

  it("the input method's own key (keyCode 229) also leaves the choice alone", () => {
    const { box, filter, choice } = World();
    filter.focus();
    const result = press(box, filter, "ArrowDown", { isComposing: false, keyCode: 229 });
    expect(document.activeElement).toBe(filter);
    expect(document.activeElement).not.toBe(choice);
    expect(result.preventDefault).not.toHaveBeenCalled();
  });

  it("a plain arrow from the filter reaches the choice and prevents the default", () => {
    const { box, filter, choice } = World();
    filter.focus();
    const result = press(box, filter, "ArrowDown", { isComposing: false });
    expect(document.activeElement).toBe(choice);
    expect(result.preventDefault).toHaveBeenCalledTimes(1);
  });
});
