/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardEvent } from "react";
import { cycleTab, reachable } from "../src/base/Overlays/overlay-focus.js";

let box: HTMLDivElement;
let a: HTMLButtonElement;
let b: HTMLButtonElement;

/** A, then a control hidden by `style` inside a wrapper of its own, then B — in document order. */
function build(style: (hidden: HTMLButtonElement) => void) {
  const button = (id: string) => {
    const el = document.createElement("button");
    el.setAttribute("id", id);
    return el;
  };
  a = button("first");
  const wrap = document.createElement("div");
  const hidden = button("hidden-one");
  wrap.append(hidden);
  style(hidden);
  box.append(a, wrap, button("last"));
  b = document.getElementById("last") as HTMLButtonElement;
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
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("the keys skip what no one can see", () => {
  it("leaves a control styled display:none out of what the keys reach", () => {
    build((el) => (el.style.display = "none"));
    expect(reachable(box)).toEqual([a, b]);
  });

  it("leaves a control inside a display:none parent out of what the keys reach", () => {
    build((el) => (el.parentElement!.style.display = "none"));
    expect(reachable(box)).toEqual([a, b]);
  });

  it("leaves a visibility:hidden control out of what the keys reach", () => {
    build((el) => (el.style.visibility = "hidden"));
    expect(reachable(box)).toEqual([a, b]);
  });

  it("moves Tab from A to B past the hidden one, and Shift+Tab back", () => {
    build((el) => (el.style.display = "none"));
    a.focus();
    const taken = press(false);
    expect(document.activeElement).toBe(b);
    expect(taken).toHaveBeenCalled();
    const back = press(true);
    expect(document.activeElement).toBe(a);
    expect(back).toHaveBeenCalled();
  });

  it("keeps a visually clipped but focusable button", () => {
    a = document.createElement("button");
    b = document.createElement("button");
    box.append(a, b);
    a.style.position = "absolute";
    a.style.width = "0";
    a.style.height = "0";
    a.style.overflow = "hidden";
    a.style.clipPath = "inset(50%)";
    expect(reachable(box)).toEqual([a, b]);
  });

  it("takes the browser's own word where it has one", () => {
    const closed = document.createElement("button");
    closed.checkVisibility = () => false;
    a.checkVisibility = b.checkVisibility = () => true;
    box.append(a, closed, b);
    expect(reachable(box)).toEqual([a, b]);
  });

  it("keeps disabled, inert and negative-tabindex controls out", () => {
    const gone = document.createElement("button");
    gone.disabled = true;
    const inert = document.createElement("button");
    const inertBox = document.createElement("div");
    inertBox.setAttribute("inert", "");
    inertBox.append(inert);
    const negative = document.createElement("button");
    negative.tabIndex = -1;
    box.append(gone, inertBox, negative, a, b);
    expect(reachable(box)).toEqual([a, b]);
  });

  it("wraps Tab from the last to the first and Shift+Tab back", () => {
    build(() => {});
    b.focus();
    press(false);
    expect(document.activeElement).toBe(a);
    press(true);
    expect(document.activeElement).toBe(b);
  });
});
