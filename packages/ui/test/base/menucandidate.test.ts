/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import type { KeyboardEvent } from "react";
import { isContextMenuKey, mailContextTrigger } from "../../src/base/index.js";
import { MENU_KEY } from "../../src/base/Overlays/menu-place.js";

function shiftMenuKey(target: HTMLButtonElement, native: { isComposing?: boolean; keyCode?: number }) {
  const open = vi.fn();
  const preventDefault = vi.fn();
  mailContextTrigger(open).onKeyDown!({
    key: MENU_KEY,
    shiftKey: true,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    target,
    currentTarget: target,
    defaultPrevented: false,
    nativeEvent: native,
    preventDefault,
  } as unknown as KeyboardEvent<HTMLButtonElement>);
  return { open, preventDefault };
}

describe("the menu key during a composition", () => {
  it("a key that finishes a candidate never opens the menu", () => {
    const { open, preventDefault } = shiftMenuKey(document.createElement("button"), { isComposing: true });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("the code the browser sends for a composing key never opens the menu", () => {
    const { open, preventDefault } = shiftMenuKey(document.createElement("button"), { keyCode: 229 });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("a raw context-menu key that carries the composing code is not the menu key", () => {
    expect(isContextMenuKey({ key: "ContextMenu", shiftKey: true, keyCode: 229 })).toBe(false);
  });

  it("the ordinary menu key still prevents once and opens once at the button", () => {
    const el = document.createElement("button");
    const { open, preventDefault } = shiftMenuKey(el, { isComposing: false, keyCode: 0 });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(el, el);
  });
});
