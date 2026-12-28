/** @vitest-environment jsdom */
/**
 * After a touch preview is released, keyboard focus moving to another square takes the preview over,
 * and the grace period after the release must not clear the focused square's hint.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSquareTip } from "../../src/mail/Lists/square-tip.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.replaceChildren();
});

/** The touch press the sister hold test uses, pointer one being the first finger. */
const press = (target: HTMLElement): React.PointerEvent<HTMLElement> =>
  ({
    currentTarget: target,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
  }) as unknown as React.PointerEvent<HTMLElement>;

describe("the preview after a touch release", () => {
  it("focus moving to another square takes the preview over and the release keeps it", () => {
    vi.useFakeTimers();
    const first = document.createElement("button");
    const second = document.createElement("button");
    document.body.append(first, second);
    const { result } = renderHook(() => useSquareTip());

    act(() => {
      result.current.down(press(first));
    });
    act(() => {
      vi.advanceTimersByTime(380);
    });
    act(() => {
      result.current.up(press(first));
    });

    act(() => {
      second.focus();
      result.current.showForFocus(second);
    });
    expect(result.current.anchor, "the focused square gets the preview during the grace period").toBe(second);
    expect(result.current.suppressClick(), "the click after a hold stays suppressed").toBe(true);

    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(result.current.anchor, "the grace period keeps the focused preview").toBe(second);
    expect(result.current.suppressClick()).toBe(false);

    act(() => {
      result.current.leave({ currentTarget: second });
    });
    expect(result.current.anchor, "leaving the focused square clears its preview").toBeNull();
  });

  it("without a focus move the released square keeps the hint until expiry", () => {
    vi.useFakeTimers();
    const first = document.createElement("button");
    const second = document.createElement("button");
    document.body.append(first, second);
    const { result } = renderHook(() => useSquareTip());

    act(() => {
      result.current.down(press(first));
    });
    act(() => {
      vi.advanceTimersByTime(380);
    });
    act(() => {
      result.current.up(press(first));
    });
    expect(result.current.anchor).toBe(first);
    expect(result.current.suppressClick()).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(result.current.anchor, "with no focus move the hint clears at expiry").toBeNull();
    expect(result.current.suppressClick()).toBe(false);
  });

  it("a square the keyboard passed on the way closes at once, also within the grace period", () => {
    vi.useFakeTimers();
    const first = document.createElement("button");
    const second = document.createElement("button");
    document.body.append(first, second);
    const { result } = renderHook(() => useSquareTip());
    act(() => result.current.down(press(first)));
    act(() => void vi.advanceTimersByTime(380));
    act(() => result.current.up(press(first)));
    act(() => {
      second.focus();
      result.current.showForFocus(second);
    });
    act(() => result.current.leave({ currentTarget: second }));
    expect(result.current.anchor).toBeNull();
    act(() => void vi.advanceTimersByTime(1100));
    expect(result.current.anchor).toBeNull();
  });
});
