/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRowHold } from "../../src/lists/row-hold.js";

const pointer = (
  over: Partial<{ pointerId: number; clientX: number; clientY: number }> = {},
): ReactPointerEvent<HTMLElement> =>
  ({
    pointerType: "touch",
    isPrimary: true,
    defaultPrevented: false,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    ...over,
  }) as unknown as ReactPointerEvent<HTMLElement>;

const click = () =>
  ({ preventDefault: vi.fn(), stopPropagation: vi.fn() }) as unknown as ReactMouseEvent<HTMLElement>;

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

function hold(fireOnRelease = true) {
  const openMenu = vi.fn();
  const holdAt = vi.fn(() => openMenu);
  const h = renderHook(() => useRowHold(holdAt, fireOnRelease));
  return { h, openMenu, holdAt };
}

describe("a long touch that turns into a scroll", () => {
  it("keeps the menu shut when the finger scrolls after the hold fired", () => {
    const { h, openMenu, holdAt } = hold();
    act(() => h.result.current.onPointerDownCapture(pointer()));
    act(() => vi.advanceTimersByTime(460));
    act(() => h.result.current.onPointerMoveCapture(pointer({ clientY: 120 })));
    act(() => h.result.current.onPointerUpCapture());
    act(() => flushFrames());
    act(() => h.result.current.onClickCapture(click()));
    expect(holdAt).toHaveBeenCalled();
    expect(openMenu).not.toHaveBeenCalled();
  });

  it("cancels at exactly the slop of six pixels", () => {
    const { h, openMenu } = hold();
    act(() => h.result.current.onPointerDownCapture(pointer()));
    act(() => vi.advanceTimersByTime(460));
    act(() => h.result.current.onPointerMoveCapture(pointer({ clientX: 6 })));
    act(() => h.result.current.onPointerUpCapture());
    act(() => flushFrames());
    act(() => h.result.current.onClickCapture(click()));
    expect(openMenu).not.toHaveBeenCalled();
  });

  it("still opens after a five-pixel move", () => {
    const { h, openMenu } = hold();
    act(() => h.result.current.onPointerDownCapture(pointer()));
    act(() => vi.advanceTimersByTime(460));
    act(() => h.result.current.onPointerMoveCapture(pointer({ clientX: 5 })));
    act(() => h.result.current.onPointerUpCapture());
    act(() => h.result.current.onClickCapture(click()));
    act(() => flushFrames());
    expect(openMenu).toHaveBeenCalledTimes(1);
  });

  it("ignores a move from another pointer", () => {
    const { h, openMenu } = hold();
    act(() => h.result.current.onPointerDownCapture(pointer()));
    act(() => vi.advanceTimersByTime(460));
    act(() => h.result.current.onPointerMoveCapture(pointer({ pointerId: 2, clientX: 120, clientY: 120 })));
    act(() => h.result.current.onPointerUpCapture());
    act(() => h.result.current.onClickCapture(click()));
    act(() => flushFrames());
    expect(openMenu).toHaveBeenCalledTimes(1);
  });

  it("fires once on the frame when the finger never moves and never clicks", () => {
    const { h, openMenu } = hold();
    act(() => h.result.current.onPointerDownCapture(pointer()));
    act(() => vi.advanceTimersByTime(460));
    act(() => h.result.current.onPointerUpCapture());
    act(() => flushFrames());
    expect(openMenu).toHaveBeenCalledTimes(1);
  });

  it("fires immediately in immediate mode once the hold ran long enough", () => {
    const { h, openMenu } = hold(false);
    act(() => h.result.current.onPointerDownCapture(pointer()));
    act(() => vi.advanceTimersByTime(450));
    expect(openMenu).toHaveBeenCalledTimes(1);
  });
});
