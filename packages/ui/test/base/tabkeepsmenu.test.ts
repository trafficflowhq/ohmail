/** @vitest-environment jsdom */
/** Ctrl, Meta or Alt plus Tab is the host's (switching tabs or windows): the menu
 * keeps its place — no close, no claim. Only a fresh, unclaimed plain or Shift Tab closes. */
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { menuKeys } from "../../src/base/Overlays/menu-keys.js";

afterEach(() => {
  document.body.innerHTML = "";
});

function World() {
  const box = document.createElement("div");
  box.setAttribute("role", "menu");
  const rows = ["apple", "birch"].map((name) => {
    const row = document.createElement("button");
    row.setAttribute("role", "menuitem");
    row.textContent = name;
    return row;
  });
  const [apple, birch] = rows as [HTMLButtonElement, HTMLButtonElement];
  box.append(...rows);
  document.body.append(box);
  return { box, apple, birch };
}

type Mods = {
  shiftKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  defaultPrevented?: boolean;
};

function press(box: HTMLElement, target: HTMLElement, key: string, mods: Mods = {}) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const flags = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...mods };
  const e = {
    key,
    currentTarget: box,
    target,
    repeat: false,
    defaultPrevented: mods.defaultPrevented ?? false,
    ...flags,
    nativeEvent: new KeyboardEvent("keydown", { key, ...mods }),
    preventDefault,
    stopPropagation,
  };
  const close = vi.fn();
  menuKeys(e as unknown as ReactKeyboardEvent<HTMLDivElement>, false, close, () => false);
  return { close, preventDefault, stopPropagation };
}

describe("Tab while the host switches tabs", () => {
  const chords = [
    ["ctrl+tab", { ctrlKey: true }],
    ["ctrl+shift+tab", { ctrlKey: true, shiftKey: true }],
    ["meta+tab", { metaKey: true }],
    ["alt+tab", { altKey: true }],
  ] as const;
  for (const [name, mods] of chords) {
    it(`${name} keeps the open menu, focus and its one stop`, () => {
      const { box, apple } = World();
      apple.focus();
      const tab = press(box, apple, "Tab", { ...mods });
      expect(tab.close).not.toHaveBeenCalled();
      expect(tab.preventDefault).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(apple);
      expect(tab.stopPropagation).toHaveBeenCalledTimes(1);
    });
  }

  it("a Tab already prevented elsewhere keeps the open menu", () => {
    const { box, birch } = World();
    birch.focus();
    const tab = press(box, birch, "Tab", { defaultPrevented: true });
    expect(tab.close).not.toHaveBeenCalled();
    expect(tab.preventDefault).not.toHaveBeenCalled();
  });

  it("a fresh plain Tab closes the menu once and claims nothing", () => {
    const { box, apple } = World();
    apple.focus();
    const tab = press(box, apple, "Tab");
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(tab.preventDefault).not.toHaveBeenCalled();
  });

  it("Shift+Tab still closes the menu once", () => {
    const { box, birch } = World();
    birch.focus();
    const tab = press(box, birch, "Tab", { shiftKey: true });
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(tab.preventDefault).not.toHaveBeenCalled();
  });
});
