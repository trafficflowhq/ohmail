/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardEvent } from "react";
import { cycleTab } from "../../src/base/Overlays/overlay-focus.js";

let box: HTMLElement;
let scroller: HTMLDivElement;
let back: HTMLButtonElement;
let person: HTMLButtonElement;
let dock: HTMLButtonElement;

function press(key: string, shiftKey: boolean) {
  const preventDefault = vi.fn();
  const e = { key, shiftKey, preventDefault } as unknown as KeyboardEvent<HTMLElement>;
  cycleTab(e, box);
  return preventDefault;
}

beforeEach(() => {
  document.body.innerHTML = "";
  const section = document.createElement("section");
  back = document.createElement("button");
  back.textContent = "Back";
  scroller = document.createElement("div");
  scroller.className = "oh-sheet-scroll";
  scroller.tabIndex = -1;
  person = document.createElement("button");
  person.textContent = "Person";
  scroller.append(person);
  dock = document.createElement("button");
  dock.textContent = "Dock";
  section.append(back, scroller, dock);
  box = section;
  document.body.append(section);
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("Tab from the reading scroller follows the reading order", () => {
  it("reaches the button inside the scroller with Tab and the way back with Shift+Tab", () => {
    scroller.focus();
    const tab = press("Tab", false);
    expect(tab).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(person);
    scroller.focus();
    const shift = press("Tab", true);
    expect(shift).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(back);
  });

  it("still wraps from the last stop to the first", () => {
    dock.focus();
    const tab = press("Tab", false);
    expect(tab).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(back);
  });
});
