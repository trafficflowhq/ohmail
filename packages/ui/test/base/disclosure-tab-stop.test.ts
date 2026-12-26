/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardEvent } from "react";
import { cycleTab, reachable } from "../../src/base/Overlays/overlay-focus.js";

let box: HTMLDivElement;
let a: HTMLButtonElement;
let b: HTMLButtonElement;
let details: HTMLDetailsElement;
let summary: HTMLElement;
let x: HTMLButtonElement;

/** A button, then a closed `<details>` holding a summary "Why" and a button X, then B. */
function build() {
  a = document.createElement("button");
  a.setAttribute("id", "first");
  details = document.createElement("details");
  summary = document.createElement("summary");
  summary.textContent = "Why";
  x = document.createElement("button");
  x.setAttribute("id", "inside-one");
  details.append(summary, x);
  b = document.createElement("button");
  b.setAttribute("id", "last");
  box.append(a, details, b);
}

function press(shiftKey: boolean) {
  const preventDefault = vi.fn();
  const e = { key: "Tab", shiftKey, preventDefault } as unknown as KeyboardEvent<HTMLElement>;
  cycleTab(e, box);
  return preventDefault;
}

beforeEach(() => {
  document.body.innerHTML = "";
  box = document.createElement("div");
  document.body.append(box);
  build();
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("a disclosure joins the tab order", () => {
  it("keeps Why reachable and X out while closed", () => {
    expect(reachable(box)).toEqual([a, summary, b]);
  });

  it("sends Tab from A and Shift+Tab from B to Why", () => {
    a.focus();
    const taken = press(false);
    expect(document.activeElement).toBe(summary);
    expect(taken).toHaveBeenCalled();
    a.focus();
    press(false);
    press(false);
    expect(document.activeElement).toBe(b);
    b.focus();
    const back = press(true);
    expect(document.activeElement).toBe(summary);
    expect(back).toHaveBeenCalled();
  });

  it("adds X while open and drops Why when tabindex says so", () => {
    details.open = true;
    expect(reachable(box)).toEqual([a, summary, x, b]);
    summary.tabIndex = -1;
    expect(reachable(box)).toEqual([a, x, b]);
  });
});
