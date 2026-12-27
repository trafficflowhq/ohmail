/** @vitest-environment jsdom */
/**
 * A second finger must not move or cancel the wait: only the primary pointer touches state and timers,
 * the same rule useSquareDrag already follows for the swipe.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSquareTip } from "../../src/mail/Lists/square-tip.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** A touch press on a square: pointer 1 is the first finger, pointer 2 a second one. */
const press = (target: HTMLElement, pointerId: number): React.PointerEvent<HTMLElement> =>
  ({
    currentTarget: target,
    pointerId,
    pointerType: "touch",
    isPrimary: pointerId === 1,
  }) as unknown as React.PointerEvent<HTMLElement>;

describe("the square hint under the first finger", () => {
  it("a second finger cannot move the waiting hint or cancel it", () => {
    vi.useFakeTimers();
    const first = document.createElement("span");
    const second = document.createElement("span");
    const { result } = renderHook(() => useSquareTip());

    act(() => {
      result.current.down(press(first, 1));
      result.current.down(press(second, 2));
    });
    act(() => {
      vi.advanceTimersByTime(380);
    });
    expect(result.current.anchor, "the hint stays under the first finger").toBe(first);
    expect(result.current.suppressClick()).toBe(true);

    act(() => {
      result.current.cancel(press(second, 2));
    });
    expect(result.current.anchor, "the second finger's release leaves the hint").toBe(first);
    expect(result.current.suppressClick()).toBe(true);
  });

  it("a second finger's release neither clears the wait nor the held hint", () => {
    vi.useFakeTimers();
    const first = document.createElement("span");
    const second = document.createElement("span");
    const { result } = renderHook(() => useSquareTip());

    act(() => {
      result.current.down(press(first, 1));
      result.current.up(press(second, 2));
    });
    act(() => {
      vi.advanceTimersByTime(380);
    });
    expect(result.current.anchor, "the wait on the first finger survives the second one's release").toBe(
      first,
    );

    act(() => {
      result.current.up(press(first, 1));
    });
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(result.current.anchor).toBeNull();
    expect(result.current.suppressClick()).toBe(false);

    // Control: a plain cancel before the wait ends leaves no hint at all.
    act(() => {
      result.current.down(press(first, 1));
      result.current.cancel();
    });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(result.current.anchor).toBeNull();
    expect(result.current.suppressClick()).toBe(false);
  });
});
