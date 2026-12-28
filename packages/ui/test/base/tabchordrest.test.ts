/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { cycleTab } from "../../src/base/Overlays/overlay-focus.js";

let box: HTMLDivElement;
let first: HTMLButtonElement;
let second: HTMLButtonElement;

beforeEach(() => {
  document.body.innerHTML = "";
  box = document.createElement("div");
  first = document.createElement("button");
  first.textContent = "first";
  second = document.createElement("button");
  second.textContent = "second";
  box.append(first, second);
  document.body.append(box);
});

afterEach(() => {
  box.remove();
  document.body.innerHTML = "";
});

function press(init: KeyboardEventInit): KeyboardEvent {
  first.focus();
  const e = new KeyboardEvent("keydown", { key: "Tab", cancelable: true, bubbles: true, ...init });
  cycleTab(e as unknown as ReactKeyboardEvent<HTMLElement>, box);
  return e;
}

describe("A chorded Tab goes back to the host, not around the dialog", () => {
  const chords: { name: string; init: KeyboardEventInit }[] = [
    { name: "Ctrl", init: { ctrlKey: true } },
    { name: "Ctrl+Shift", init: { ctrlKey: true, shiftKey: true } },
    { name: "Alt", init: { altKey: true } },
    { name: "Meta", init: { metaKey: true } },
  ];
  it.each(chords)("$name with Tab cancels nothing and keeps the keys on the first stop", ({ init }) => {
    const e = press(init);
    expect(e.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(first);
  });

  it("Shift alone still walks back and wraps to the last stop", () => {
    const e = press({ shiftKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(second);
  });
});
