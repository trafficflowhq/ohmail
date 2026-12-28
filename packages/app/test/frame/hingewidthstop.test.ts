/** @vitest-environment jsdom */
/** A window width change during a drawer swipe ends that swipe: its late release closes nothing. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRailGesture } from "../../src/frame/rail-gesture.js";

vi.mock("@ohmail/ui/base", () => ({
  motionReduced: () => true,
  motionMs: () => 0,
  motionEase: () => "linear",
}));

let frameEl: HTMLDivElement;
let panelEl: HTMLDivElement;
const frame = { current: null as HTMLDivElement | null };
const panel = { current: null as HTMLDivElement | null };
let calls: boolean[];
const setOpen = (open: boolean): void => {
  calls.push(open);
};
let widthDescriptor: PropertyDescriptor | undefined;

function setWidth(px: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: px });
}

function resize(): void {
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

function pointer(type: string, id: number, x: number): void {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 60 });
  Object.assign(event, { pointerId: id, pointerType: "touch", isPrimary: true });
  panelEl.dispatchEvent(event);
}

beforeEach(() => {
  calls = [];
  widthDescriptor = Object.getOwnPropertyDescriptor(window, "innerWidth");
  setWidth(375);
  frameEl = document.createElement("div");
  panelEl = document.createElement("div");
  frameEl.append(panelEl);
  document.body.append(frameEl);
  frame.current = frameEl;
  panel.current = panelEl;
  vi.spyOn(panelEl, "getBoundingClientRect").mockImplementation(() => {
    const width = Math.min(300, window.innerWidth * 0.8);
    return {
      width,
      left: 0,
      top: 0,
      right: width,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  });
  renderHook(() => useRailGesture(frame, panel, true, true, setOpen));
});

afterEach(() => {
  cleanup();
  frame.current = null;
  panel.current = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  if (widthDescriptor) Object.defineProperty(window, "innerWidth", widthDescriptor);
});

describe("a drawer swipe meets a changed window width", () => {
  it("ends the swipe at the resize so the late release closes nothing", () => {
    act(() => {
      pointer("pointerdown", 1, 200);
      pointer("pointermove", 1, 70);
    });
    setWidth(320);
    resize();
    act(() => {
      pointer("pointerup", 1, 70);
    });
    expect(calls, "the release after a width change closes nothing").toEqual([]);
  });

  it("still closes a swipe whose resize left the width unchanged", () => {
    act(() => {
      pointer("pointerdown", 2, 200);
      pointer("pointermove", 2, 70);
    });
    resize();
    act(() => {
      pointer("pointerup", 2, 70);
    });
    expect(calls, "one release after a width-less resize still closes once").toEqual([false]);
  });
});
