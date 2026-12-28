/** @vitest-environment jsdom */
/** When reduced motion takes over mid-drag, the open drawer must return to its place. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRailGesture } from "../../src/frame/rail-gesture.js";

const motion = vi.hoisted(() => ({ reduced: false }));

vi.mock("@ohmail/ui/base", () => ({
  motionReduced: () => motion.reduced,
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

function pointer(type: string, x: number): void {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 60 });
  // button is already 0 on a constructed event; the rest is pointer-only ground jsdom lacks.
  Object.assign(event, { pointerId: 1, pointerType: "touch", isPrimary: true });
  panelEl.dispatchEvent(event);
}

beforeEach(() => {
  calls = [];
  motion.reduced = false;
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

describe("reduced motion taking over while the drawer is dragged", () => {
  it("returns the open drawer to its place and clears the scrim when motion stops mid-swipe", () => {
    act(() => {
      pointer("pointerdown", 200);
      pointer("pointermove", 140);
    });
    expect(panelEl.style.transform, "the drag shows its offset before the switch").toBe("translateX(-60px)");
    act(() => {
      motion.reduced = true;
      pointer("pointerup", 200);
    });
    expect(calls, "the release at the start chooses open once").toEqual([true]);
    expect(panelEl.style.transform, "the drag offset is gone").toBe("");
    expect(frameEl.style.getPropertyValue("--oh-drawer-scrim"), "the dimming is gone").toBe("");
  });

  it("leaves the panel clean when reduced motion is on from the outset and the swipe closes", () => {
    motion.reduced = true;
    act(() => {
      pointer("pointerdown", 200);
      pointer("pointermove", 70);
      pointer("pointerup", 70);
    });
    expect(calls, "the closing swipe chooses shut once").toEqual([false]);
    expect(panelEl.style.transform, "no drag was ever drawn").toBe("");
    expect(frameEl.style.getPropertyValue("--oh-drawer-scrim"), "no scrim was ever drawn").toBe("");
  });
});
