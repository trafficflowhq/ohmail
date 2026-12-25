/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardEvent } from "react";
import { cycleTab } from "../../src/base/Overlays/overlay-focus.js";

let box: HTMLDivElement;

function press(key: string, shiftKey: boolean) {
  const preventDefault = vi.fn();
  const e = { key, shiftKey, preventDefault } as unknown as KeyboardEvent<HTMLElement>;
  cycleTab(e, box);
  return preventDefault;
}

beforeEach(() => {
  document.body.innerHTML = "";
  const outside = document.createElement("button");
  box = document.createElement("div");
  box.setAttribute("role", "dialog");
  box.tabIndex = -1;
  document.body.append(outside, box);
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("Tab waits inside the dialog while nothing can be reached", () => {
  it("holds Tab and Shift+Tab on the dialog when its only button is disabled", () => {
    const button = document.createElement("button");
    button.disabled = true;
    box.append(button);
    box.focus();
    const tab = press("Tab", false);
    expect(tab).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(box);
    const back = press("Tab", true);
    expect(back).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(box);
  });

  it("holds Tab on the dialog while it holds no children at all", () => {
    box.focus();
    const tab = press("Tab", false);
    expect(tab).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(box);
    const back = press("Tab", true);
    expect(back).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(box);
  });

  it("cycles as before and leaves other keys alone once two buttons are enabled", () => {
    const first = document.createElement("button");
    const second = document.createElement("button");
    box.append(first, second);
    box.focus();
    press("Tab", false);
    expect(document.activeElement).toBe(first);
    press("Tab", true);
    expect(document.activeElement).toBe(second);
    const arrow = press("ArrowDown", false);
    expect(arrow).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(second);
  });
});
