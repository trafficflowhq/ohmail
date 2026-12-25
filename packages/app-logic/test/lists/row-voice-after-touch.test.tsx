/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRowHold } from "../../src/lists/row-hold.js";

const pointer = (): ReactPointerEvent<HTMLElement> =>
  ({
    pointerType: "touch",
    isPrimary: true,
    defaultPrevented: false,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
  }) as unknown as ReactPointerEvent<HTMLElement>;

const click = (detail: number) =>
  ({ detail, preventDefault: vi.fn(), stopPropagation: vi.fn() }) as unknown as ReactMouseEvent<HTMLElement>;

let frames: FrameRequestCallback[] = [];
const flushFrames = () => {
  const due = frames;
  frames = [];
  for (const frame of due) frame(0);
};

beforeEach(() => {
  vi.useFakeTimers();
  frames = [];
  vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return 1;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function hold() {
  const openMenu = vi.fn();
  const holdAt = vi.fn(() => openMenu);
  const h = renderHook(() => useRowHold(holdAt, true));
  return { h, openMenu, holdAt };
}

describe("a cancelled hold leaves the next activation alone", () => {
  it("does not swallow the independent click after the hold fired and the pointer was cancelled", () => {
    const { h, openMenu } = hold();
    act(() => h.result.current.onPointerDownCapture(pointer()));
    act(() => vi.advanceTimersByTime(460));
    act(() => h.result.current.onPointerCancelCapture());
    const event = click(0);
    act(() => h.result.current.onClickCapture(event));
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.stopPropagation).not.toHaveBeenCalled();
    expect(openMenu).not.toHaveBeenCalled();
  });

  it("still swallows the click and fires the menu once after an untouched hold with pointerup", () => {
    const { h, openMenu } = hold();
    act(() => h.result.current.onPointerDownCapture(pointer()));
    act(() => vi.advanceTimersByTime(460));
    act(() => h.result.current.onPointerUpCapture());
    const event = click(1);
    act(() => h.result.current.onClickCapture(event));
    act(() => flushFrames());
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(openMenu).toHaveBeenCalledTimes(1);
  });
});
