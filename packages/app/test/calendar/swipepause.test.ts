/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MouseEvent, PointerEvent } from "react";
import { useCalendarSwipe } from "../../src/calendar/use-calendar-swipe.js";

/** One touch point as the browser hands it to a React pointer handler. */
function touch(id: number, x: number, y: number): PointerEvent<HTMLElement> {
  return {
    pointerId: id,
    pointerType: "touch",
    isPrimary: true,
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

describe("a touch whose focus leaves the window mid-swipe", () => {
  it("steps and folds nothing when blur interrupts the gesture", () => {
    const { handlers, step, fold, unmount } = mounted();
    handlers.onPointerDown(touch(1, 200, 100));
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    handlers.onPointerUp(touch(1, 140, 100));
    expect(step).not.toHaveBeenCalled();
    expect(fold).not.toHaveBeenCalled();
    const plain = document.createElement("div");
    const after = click(1, plain);
    handlers.onClickCapture(after);
    expect(after.preventDefault).not.toHaveBeenCalled();
    expect(after.stopPropagation).not.toHaveBeenCalled();

    // The same interruption on a straight-up release folds nothing either.
    handlers.onPointerDown(touch(1, 200, 100));
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    handlers.onPointerUp(touch(1, 200, 60));
    expect(step).not.toHaveBeenCalled();
    expect(fold).not.toHaveBeenCalled();
    const alsoPlain = document.createElement("div");
    const later = click(1, alsoPlain);
    handlers.onClickCapture(later);
    expect(later.preventDefault).not.toHaveBeenCalled();
    expect(later.stopPropagation).not.toHaveBeenCalled();
    unmount();
  });

  it("still steps once and eats the click on a fresh touch after focus returns", () => {
    const { handlers, step, fold, unmount } = mounted();
    handlers.onPointerDown(touch(1, 200, 100));
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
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
