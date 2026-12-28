/** @vitest-environment jsdom */
/** A page swapped away and back mid-drag must not eat the next full swipe. */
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

/** jsdom may lack PageTransitionEvent; a plain event carrying persisted is the same ground. */
function pageSwap(): void {
  const init = { persisted: true };
  const make =
    typeof PageTransitionEvent === "function"
      ? (type: string): Event => new PageTransitionEvent(type, init)
      : (type: string): Event => Object.assign(new Event(type), init);
  window.dispatchEvent(make("pagehide"));
  window.dispatchEvent(make("pageshow"));
}

function swipe(id: number): void {
  act(() => {
    pointer("pointerdown", id, 200);
    pointer("pointermove", id, 130);
    pointer("pointermove", id, 70);
    pointer("pointerup", id, 70);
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

describe("a drawer drag cut short by the page being swapped", () => {
  it("leaves the next full swipe closing the drawer after the page returns", () => {
    act(() => {
      pointer("pointerdown", 1, 200);
      pointer("pointermove", 1, 70);
      pageSwap();
    });
    expect(calls, "the interrupted drag chooses nothing").toEqual([]);
    swipe(2);
    expect(calls, "the swipe after the return closes once").toEqual([false]);
  });

  it("closes on a full swipe that was never interrupted", () => {
    swipe(1);
    expect(calls, "an uninterrupted swipe closes once").toEqual([false]);
  });
});
