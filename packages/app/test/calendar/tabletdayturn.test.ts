/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PointerEvent } from "react";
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

/** A pen lift or cancel that arrives while the finger is still down. */
function pen(id: number, x: number, y: number): PointerEvent<HTMLElement> {
  return {
    pointerId: id,
    pointerType: "pen",
    isPrimary: false,
    clientX: x,
    clientY: y,
    target: document.createElement("div"),
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as PointerEvent<HTMLElement>;
}

function mounted() {
  const step = vi.fn();
  const fold = vi.fn();
  const { result } = renderHook(() => useCalendarSwipe(step, fold));
  return { handlers: result.current, step, fold };
}

describe("a tablet keeps its day swipe when the pen lifts", () => {
  it("still steps when a pen's up interrupts the finger before the finger lifts", () => {
    const { handlers, step } = mounted();
    handlers.onPointerDown(touch(1, 200, 100));
    handlers.onPointerUp(pen(7, 200, 100));
    handlers.onPointerUp(touch(1, 140, 100));
    expect(step.mock.calls).toEqual([[1]]);
  });

  it("still steps when a pen cancel interrupts the finger before the finger lifts", () => {
    const { handlers, step } = mounted();
    handlers.onPointerDown(touch(1, 200, 100));
    handlers.onPointerCancel(pen(7, 200, 100));
    handlers.onPointerUp(touch(1, 140, 100));
    expect(step.mock.calls).toEqual([[1]]);
  });

  it("steps nothing when the finger itself is cancelled before it lifts", () => {
    const { handlers, step } = mounted();
    handlers.onPointerDown(touch(1, 200, 100));
    handlers.onPointerCancel(touch(1, 200, 100));
    handlers.onPointerUp(touch(1, 140, 100));
    expect(step).not.toHaveBeenCalled();
  });
});
