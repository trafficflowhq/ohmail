/** @vitest-environment jsdom */
/** Under a larger text size the drawer's travel and the panel's width are both the page's px. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UI_ZOOM_VAR } from "@ohmail/app-logic/geometry";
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

/** How far the panel is drawn from its place, in px. */
function drawn(): number {
  return Number.parseFloat(panelEl.style.transform.replace("translateX(", "").replace("px)", ""));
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
  document.documentElement.style.removeProperty(UI_ZOOM_VAR);
  vi.restoreAllMocks();
});

describe("the drawer under a larger text size", () => {
  it("moves the panel by the page's px: a hundred and fifty px in the window move it a hundred", () => {
    document.documentElement.style.setProperty(UI_ZOOM_VAR, "1.5");
    act(() => {
      pointer("pointerdown", 200);
      pointer("pointermove", 50);
    });
    expect(drawn()).toBe(-100);
  });

  it("at the full size, the same hundred px of finger move it a hundred as well", () => {
    act(() => {
      pointer("pointerdown", 200);
      pointer("pointermove", 100);
    });
    expect(drawn()).toBe(-100);
  });

  it("closes at the same share of its width as at the full size", () => {
    document.documentElement.style.setProperty(UI_ZOOM_VAR, "1.5");
    motion.reduced = true;
    act(() => {
      pointer("pointerdown", 200);
      pointer("pointermove", 90);
      pointer("pointerup", 90);
    });
    expect(calls).toEqual([false]);
  });
});
