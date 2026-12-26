/** @vitest-environment jsdom */
/**
 * ESCAPE WHILE A WORD IS BEING COMPOSED: the menu must keep the zone filter's
 * candidates for the input method. An Escape with isComposing, or the input
 * method's own key (keyCode 229), closes nothing, prevents nothing and never
 * reaches a custom onKey; a toolbar shortcut letter with keyCode 229 clicks
 * no command. A plain Escape still prevents and closes exactly once.
 */
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/base/Overlays/overlay-escape.js", () => ({
  closeTopmost: vi.fn(),
}));

import { closeTopmost } from "../../src/base/Overlays/overlay-escape.js";
import { menuKeys } from "../../src/base/Overlays/menu-keys.js";

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

function World() {
  const box = document.createElement("div");
  box.setAttribute("role", "menu");
  const filter = document.createElement("input");
  filter.type = "text";
  const shortcut = document.createElement("button");
  shortcut.setAttribute("aria-keyshortcuts", "e");
  box.append(filter, shortcut);
  document.body.append(box);
  return { box, filter, shortcut };
}

function press(
  target: HTMLElement,
  key: string,
  flags: { isComposing?: boolean; keyCode?: number },
  dialog: boolean,
  onKey?: (e: ReactKeyboardEvent<HTMLDivElement>) => boolean,
  toolbarMenu?: boolean,
) {
  const { isComposing, keyCode, ...init } = flags;
  const nativeEvent = new KeyboardEvent("keydown", { key, isComposing, cancelable: true, ...init });
  if (keyCode !== undefined) Object.defineProperty(nativeEvent, "keyCode", { value: keyCode });
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const e = {
    key,
    currentTarget: document.body.querySelector<HTMLElement>('[role="menu"]')!,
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
  menuKeys(e as unknown as ReactKeyboardEvent<HTMLDivElement>, dialog, vi.fn(), onKey, toolbarMenu);
  return { preventDefault, stopPropagation };
}

describe("Escape while a word is being composed", () => {
  it("a composing Escape in a dialog closes nothing, prevents nothing and skips onKey", () => {
    const { filter } = World();
    filter.focus();
    const onKey = vi.fn(() => false);
    const first = press(filter, "Escape", { isComposing: true }, true, onKey);
    expect(closeTopmost).not.toHaveBeenCalled();
    expect(first.preventDefault).not.toHaveBeenCalled();
    expect(onKey).not.toHaveBeenCalled();
    expect(first.stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("the input method's own Escape (keyCode 229) closes nothing, prevents nothing and skips onKey", () => {
    const { filter } = World();
    filter.focus();
    const onKey = vi.fn(() => false);
    const second = press(filter, "Escape", { isComposing: false, keyCode: 229 }, true, onKey);
    expect(closeTopmost).not.toHaveBeenCalled();
    expect(second.preventDefault).not.toHaveBeenCalled();
    expect(onKey).not.toHaveBeenCalled();
    expect(second.stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("a toolbar shortcut letter with keyCode 229 clicks no command; a plain Escape closes once", () => {
    const { shortcut } = World();
    const click = vi.fn();
    shortcut.addEventListener("click", click);
    press(shortcut, "e", { isComposing: false, keyCode: 229 }, false, undefined, true);
    expect(click).not.toHaveBeenCalled();
    const result = press(shortcut, "Escape", { isComposing: false }, false, undefined, true);
    expect(result.preventDefault).toHaveBeenCalledTimes(1);
    expect(closeTopmost).toHaveBeenCalledTimes(1);
  });
});
