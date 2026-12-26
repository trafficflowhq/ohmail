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

/** Hold, release the pointer, then the frame fires the menu although no click came. */
function heldAndReleased(h: ReturnType<typeof hold>) {
  act(() => h.result.current.onPointerDownCapture(pointer()));
  act(() => vi.advanceTimersByTime(460));
  act(() => h.result.current.onPointerUpCapture());
  act(() => flushFrames());
}

describe("keyboard activation after a hold without a release click", () => {
  it("lets a click with no detail pass through when the frame already fired the menu", () => {
    const { h, openMenu } = hold();
    heldAndReleased(h);
    expect(openMenu).toHaveBeenCalledTimes(1);
    const event = click(0);
    act(() => h.result.current.onClickCapture(event));
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.stopPropagation).not.toHaveBeenCalled();
    expect(openMenu).toHaveBeenCalledTimes(1);
  });

  it("still swallows a delayed real pointer click once and never reopens the menu", () => {
    const { h, openMenu } = hold();
    heldAndReleased(h);
    const event = click(1);
    act(() => h.result.current.onClickCapture(event));
    act(() => flushFrames());
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(openMenu).toHaveBeenCalledTimes(1);
  });
});
