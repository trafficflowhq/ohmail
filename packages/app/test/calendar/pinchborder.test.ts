/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MouseEvent, PointerEvent } from "react";
import { useCalendarSwipe } from "../../src/calendar/use-calendar-swipe.js";

/** One touch point as the browser hands it to a React pointer handler. */
function touch(id: number, x: number, y: number, primary = true): PointerEvent<HTMLElement> {
  return {
    pointerId: id,
    pointerType: "touch",
    isPrimary: primary,
    clientX: x,
    clientY: y,
    target: document.createElement("div"),
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as PointerEvent<HTMLElement>;
}

/** A plain click as the browser sends it after a touch release. */
function click(detail: number, target: Element): MouseEvent<HTMLElement> {
  return {
    detail,
    target,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as MouseEvent<HTMLElement>;
}

function mounted() {
  const step = vi.fn();
  const fold = vi.fn();
  const { result, unmount } = renderHook(() => useCalendarSwipe(step, fold));
  return { handlers: result.current, step, fold, unmount };
}

/** A second touch landing on a sibling button outside the calendar surface. */
function pressOutside() {
  const button = document.createElement("button");
  document.body.append(button);
  button.dispatchEvent(
    Object.assign(new Event("pointerdown", { bubbles: true }), {
      pointerType: "touch",
      pointerId: 2,
      isPrimary: false,
    }),
  );
  button.remove();
}

describe("a pinch that straddles the grid and its neighbour", () => {
  it("steps and folds nothing when the second touch lands on a sibling outside the grid", () => {
    const { handlers, step, fold, unmount } = mounted();
    handlers.onPointerDown(touch(1, 200, 100));
    pressOutside();
    handlers.onPointerUp(touch(1, 140, 100));
    expect(step).not.toHaveBeenCalled();
    expect(fold).not.toHaveBeenCalled();
    const plain = document.createElement("div");
    const after = click(1, plain);
    handlers.onClickCapture(after);
    expect(after.preventDefault).not.toHaveBeenCalled();
    expect(after.stopPropagation).not.toHaveBeenCalled();

    // From a fresh down with the second touch outside, a straight-up release folds nothing either.
    handlers.onPointerDown(touch(1, 200, 100));
    pressOutside();
    handlers.onPointerUp(touch(1, 200, 70));
    expect(step).not.toHaveBeenCalled();
    expect(fold).not.toHaveBeenCalled();
    const alsoPlain = document.createElement("div");
    const later = click(1, alsoPlain);
    handlers.onClickCapture(later);
    expect(later.preventDefault).not.toHaveBeenCalled();
    unmount();
  });

  it("still steps once and eats the click when no second touch lands anywhere", () => {
    const { handlers, step, fold, unmount } = mounted();
    handlers.onPointerDown(touch(1, 200, 100));
    handlers.onPointerUp(touch(1, 140, 100));
    expect(step).toHaveBeenCalledTimes(1);
    expect(step).toHaveBeenCalledWith(1);
    expect(fold).not.toHaveBeenCalled();
    const plain = document.createElement("div");
    const after = click(1, plain);
    handlers.onClickCapture(after);
    expect(after.preventDefault).toHaveBeenCalledTimes(1);
    expect(after.stopPropagation).toHaveBeenCalledTimes(1);
    unmount();
  });
});
