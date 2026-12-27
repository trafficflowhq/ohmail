/** @vitest-environment jsdom */
/** A swipe that turns back before release keeps the drawer where it was. */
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
  Object.assign(event, { pointerId: 1, pointerType: "touch", isPrimary: true });
  Object.defineProperty(event, "timeStamp", { value: time });
  panelEl.dispatchEvent(event);
}

function gesture(points: readonly (readonly [string, number, number])[]): void {
  act(() => {
    for (const [type, x, time] of points) pointer(type, x, time);
  });
}

function start(open: boolean): void {
  renderHook(() => useRailGesture(frame, panel, true, open, setOpen));
}

beforeEach(() => {
  calls = [];
  frameEl = document.createElement("div");
  panelEl = document.createElement("div");
  frameEl.setAttribute("data-drawer-edge", "");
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
});

afterEach(() => {
  cleanup();
  frame.current = null;
  panel.current = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("a drawer swipe that turns back", () => {
  it("stays open when the closing swipe returns before release", () => {
    start(true);
    gesture([
      ["pointerdown", 260, 1],
      ["pointermove", 200, 41],
      ["pointerup", 235, 61],
    ]);
    expect(calls, "the turn-back keeps the drawer open").toEqual([true]);
  });

  it("stays closed when the opening swipe returns before release", () => {
    start(false);
    gesture([
      ["pointerdown", 5, 1],
      ["pointermove", 65, 41],
      ["pointerup", 30, 61],
    ]);
    expect(calls, "the turn-back keeps the drawer closed").toEqual([false]);
  });

  it("still closes when the release stays at the last move", () => {
    start(true);
    gesture([
      ["pointerdown", 260, 1],
      ["pointermove", 220, 41],
      ["pointerup", 219, 51],
    ]);
    expect(calls, "the slow last pixel still snaps closed").toEqual([false]);
  });
});
