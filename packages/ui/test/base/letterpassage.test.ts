/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardEvent } from "react";
import { cycleTab } from "../../src/base/Overlays/overlay-focus.js";

let box: HTMLElement;
let before: HTMLButtonElement;
let frame: HTMLIFrameElement;
let after: HTMLButtonElement;

function press(key: string, shiftKey: boolean) {
  const preventDefault = vi.fn();
  const e = { key, shiftKey, preventDefault } as unknown as KeyboardEvent<HTMLElement>;
  cycleTab(e, box);
  return preventDefault;
}

beforeEach(() => {
  document.body.innerHTML = "";
  const section = document.createElement("section");
  before = document.createElement("button");
  before.textContent = "Before the frame";
  frame = document.createElement("iframe");
  frame.className = "mb-frame";
  after = document.createElement("button");
  after.textContent = "After the frame";
  section.append(before, frame, after);
  document.body.append(section);
  box = section;
  frame.contentDocument?.body.append(Object.assign(document.createElement("a"), { href: "#x" }));
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("Tab between reader controls reaches a link inside a framed letter", () => {
  it("leaves Tab and Shift+Tab to the browser across a frame between two controls", () => {
    before.focus();
    expect(press("Tab", false)).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(before);
    after.focus();
    expect(press("Tab", true)).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(after);
  });

  it("cycles past the frame itself once the frame takes no keys", () => {
    frame.tabIndex = -1;
    before.focus();
    expect(press("Tab", false)).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(after);
  });
});
