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
  const { result } = renderHook(() => useCalendarSwipe(step, fold));
  return { handlers: result.current, step, fold };
}

describe("a pinch keeps the days where they stand", () => {
  it("steps nothing when a second finger joins and the primary later releases, in either release order", () => {
    // Primary first, second releases after: the release of the primary at 140 must not step.
    const first = mounted();
    first.handlers.onPointerDown(touch(1, 200, 100));
    first.handlers.onPointerDown(touch(2, 250, 100, false));
    first.handlers.onPointerUp(touch(1, 140, 100));
    expect(first.step).not.toHaveBeenCalled();
    expect(first.fold).not.toHaveBeenCalled();
    const plain = document.createElement("div");
    const after = click(1, plain);
    first.handlers.onClickCapture(after);
    expect(after.preventDefault).not.toHaveBeenCalled();
    expect(after.stopPropagation).not.toHaveBeenCalled();

    // Second finger releases before the primary: the late primary release must not step either.
    const second = mounted();
    second.handlers.onPointerDown(touch(1, 200, 100));
    second.handlers.onPointerDown(touch(2, 250, 100, false));
    second.handlers.onPointerUp(touch(2, 250, 100, false));
    second.handlers.onPointerUp(touch(1, 140, 100));
    expect(second.step).not.toHaveBeenCalled();
    expect(second.fold).not.toHaveBeenCalled();
    const alsoPlain = document.createElement("div");
    const later = click(1, alsoPlain);
    second.handlers.onClickCapture(later);
    expect(later.preventDefault).not.toHaveBeenCalled();
    expect(later.stopPropagation).not.toHaveBeenCalled();
  });

  it("steps nothing when a second finger joins and the primary releases straight up", () => {
    const { handlers, step, fold } = mounted();
    handlers.onPointerDown(touch(1, 200, 100));
    handlers.onPointerDown(touch(2, 250, 100, false));
    handlers.onPointerUp(touch(1, 200, 50));
    expect(step).not.toHaveBeenCalled();
    expect(fold).not.toHaveBeenCalled();
    const plain = document.createElement("div");
    const after = click(1, plain);
    handlers.onClickCapture(after);
    expect(after.preventDefault).not.toHaveBeenCalled();
    expect(after.stopPropagation).not.toHaveBeenCalled();
  });

  it("still steps and eats the click for a lone finger going from 200 to 140", () => {
    const { handlers, step, fold } = mounted();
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
  });

  it("folds for a lone finger moving thirty pixels up", () => {
    const { handlers, step, fold } = mounted();
    handlers.onPointerDown(touch(1, 200, 100));
    handlers.onPointerUp(touch(1, 200, 70));
    expect(fold).toHaveBeenCalledTimes(1);
    expect(fold).toHaveBeenCalledWith(true);
    expect(step).not.toHaveBeenCalled();
  });

  it("does nothing at all when the touch is cancelled before it lifts", () => {
    const { handlers, step, fold } = mounted();
    handlers.onPointerDown(touch(1, 200, 100));
    handlers.onPointerCancel();
    handlers.onPointerUp(touch(1, 140, 100));
    expect(step).not.toHaveBeenCalled();
    expect(fold).not.toHaveBeenCalled();
  });
});
