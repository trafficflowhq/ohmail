/** @vitest-environment jsdom */
/** A touch lost to the window's focus must not eat the next swipe, and its late release must do nothing. */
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

function pointer(type: string, id: number, x: number): void {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 60 });
  // button is already 0 on a constructed event; the rest is pointer-only ground jsdom lacks.
  Object.assign(event, { pointerId: id, pointerType: "touch", isPrimary: true });
  panelEl.dispatchEvent(event);
}

function swipe(id: number, up = true): void {
  act(() => {
    pointer("pointerdown", id, 200);
    pointer("pointermove", id, 130);
    pointer("pointermove", id, 70);
    if (up) pointer("pointerup", id, 70);
  });
}

beforeEach(() => {
  calls = [];
  frameEl = document.createElement("div");
  panelEl = document.createElement("div");
  frameEl.append(panelEl);
  document.body.append(frameEl);
  frame.current = frameEl;
  panel.current = panelEl;
  vi.spyOn(panelEl, "getBoundingClientRect").mockReturnValue({
    width: 300,
    left: 0,
    top: 0,
    right: 300,
    bottom: 600,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
  renderHook(() => useRailGesture(frame, panel, true, true, setOpen));
});

afterEach(() => {
  cleanup();
  frame.current = null;
  panel.current = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("a touch taken by the window losing focus", () => {
  it("leaves the next full swipe working and the late release empty", () => {
    act(() => {
      pointer("pointerdown", 1, 200);
      pointer("pointermove", 1, 70);
      window.dispatchEvent(new Event("blur"));
    });
    expect(calls, "the lost touch chooses nothing").toEqual([]);
    swipe(2);
    expect(calls, "the next swipe closes once").toEqual([false]);
  });

  it("takes the late release of the lost touch for nothing", () => {
    act(() => {
      pointer("pointerdown", 1, 200);
      pointer("pointermove", 1, 70);
      window.dispatchEvent(new Event("blur"));
      pointer("pointerup", 1, 70);
    });
    expect(calls, "a late release after the blur closes nothing").toEqual([]);
    swipe(3);
    expect(calls, "a swipe that was never interrupted still closes once").toEqual([false]);
  });
});
