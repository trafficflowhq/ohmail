/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRowHold } from "../../src/lists/row-hold.js";

const pointer = (clientX: number, clientY: number): ReactPointerEvent<HTMLElement> =>
  ({
    pointerType: "touch",
    isPrimary: true,
    defaultPrevented: false,
    pointerId: 1,
    clientX,
    clientY,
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

/** A press at the point whose hold matured; the release still has to decide what it did. */
function maturedHoldAt(x: number, y: number) {
  const select = vi.fn();
  const holdAt = vi.fn(() => select);
  const h = renderHook(() => useRowHold(holdAt, true));
  act(() => h.result.current.onPointerDownCapture(pointer(x, y)));
  act(() => vi.advanceTimersByTime(460));
  return { h, select };
}

describe("release after a drag", () => {
  it("drops the pending select when the release lands past the drag slop", () => {
    const { h, select } = maturedHoldAt(100, 220);
    const up: (e: ReactPointerEvent<HTMLElement>) => void = h.result.current.onPointerUpCapture;
    act(() => up(pointer(112, 220)));
    act(() => flushFrames());
    const event = click(1);
    act(() => h.result.current.onClickCapture(event));
    expect(select).not.toHaveBeenCalled();
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
  });

  it("keeps the pending select for a release within the drag slop", () => {
    const { h, select } = maturedHoldAt(100, 220);
    const up: (e: ReactPointerEvent<HTMLElement>) => void = h.result.current.onPointerUpCapture;
    act(() => up(pointer(102, 220)));
    act(() => flushFrames());
    expect(select).toHaveBeenCalledTimes(1);
    act(() => h.result.current.onClickCapture(click(1)));
    expect(select).toHaveBeenCalledTimes(1);
  });
});
