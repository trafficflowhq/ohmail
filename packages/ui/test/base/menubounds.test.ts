/** @vitest-environment jsdom */
/**
 * HOME AND END WITH CTRL, META OR ALT ARE DOCUMENT JUMPS: a menu with enabled
 * rows keeps such keys from app shortcuts, but moves no focus and leaves the
 * browser default alone.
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
  const choice = (name: string) => {
    const row = document.createElement("button");
    row.setAttribute("role", "menuitem");
    row.textContent = name;
    return row;
  };
  const apple = choice("apple");
  const birch = choice("birch");
  box.append(apple, birch);
  document.body.append(box);
  return { box, apple, birch };
}

function press(
  box: HTMLElement,
  target: HTMLElement,
  key: string,
  mods: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } = {},
) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const flags = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...mods };
  const e = {
    key,
    currentTarget: box,
    target,
    repeat: false,
    ...flags,
    nativeEvent: new KeyboardEvent("keydown", { key, ...flags }),
    preventDefault,
    stopPropagation,
  };
  menuKeys(e as unknown as ReactKeyboardEvent<HTMLDivElement>, false, vi.fn(), undefined);
  return { preventDefault, stopPropagation };
}

describe("jump bounds on menu rows", () => {
  it("alt+home from a focused row keeps focus and blocks app shortcuts, without claiming the key", () => {
    const { box, birch } = World();
    birch.focus();
    const home = press(box, birch, "Home", { altKey: true });
    expect(document.activeElement).toBe(birch);
    expect(home.preventDefault).not.toHaveBeenCalled();
    expect(home.stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("ctrl+end from a focused row keeps focus and blocks app shortcuts, without claiming the key", () => {
    const { box, apple } = World();
    apple.focus();
    const end = press(box, apple, "End", { ctrlKey: true });
    expect(document.activeElement).toBe(apple);
    expect(end.preventDefault).not.toHaveBeenCalled();
    expect(end.stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("plain end from a choice still moves focus and claims the key", () => {
    const { box, apple, birch } = World();
    apple.focus();
    const end = press(box, apple, "End");
    expect(document.activeElement).toBe(birch);
    expect(end.preventDefault).toHaveBeenCalledTimes(1);
  });
});
