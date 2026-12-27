/** @vitest-environment jsdom */
/** The drawer snaps at where the finger let go, not where it last paused. */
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

function pointer(type: string, x: number, time: number): void {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 60 });
  // button is already 0 on a constructed event; the rest is pointer-only ground jsdom lacks.
  Object.assign(event, { pointerId: 1, pointerType: "touch", isPrimary: true });
  Object.defineProperty(event, "timeStamp", { value: time });
  panelEl.dispatchEvent(event);
}

function gesture(points: readonly (readonly [string, number, number])[]): void {
  act(() => {
    for (const [type, x, time] of points) pointer(type, x, time);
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

describe("the release of a drawer swipe", () => {
  it("keeps the flick of the last move when the final pixel comes slowly", () => {
    gesture([
      ["pointerdown", 260, 1],
      ["pointermove", 220, 41],
      ["pointerup", 219, 51],
    ]);
    expect(calls, "the slow last pixel still snaps closed").toEqual([false]);
  });

  it("closes on a release past a third of the width though the last move was slow", () => {
    gesture([
      ["pointerdown", 260, 1],
      ["pointermove", 170, 301],
      ["pointerup", 148, 601],
    ]);
    expect(calls, "the release past a third closes").toEqual([false]);
  });

  it("stays open on a release pulled back short of the flick", () => {
    gesture([
      ["pointerdown", 260, 1],
      ["pointermove", 150, 301],
      ["pointerup", 180, 601],
    ]);
    expect(calls, "the release pulled back short stays open").toEqual([true]);
  });
});
