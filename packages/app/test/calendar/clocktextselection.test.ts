import type { KeyboardEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import { timeKeys } from "../../src/calendar/time-picker-handlers.js";

/** Calls timeKeys as the hour field does and returns the spies it may touch. */
function press(key: string, active: boolean, shift: boolean) {
  const show = vi.fn();
  const close = vi.fn();
  const commit = vi.fn();
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const event = {
    key,
    shiftKey: shift,
    nativeEvent: { isComposing: false },
    currentTarget: {} as HTMLInputElement,
    preventDefault,
    stopPropagation,
  } as unknown as KeyboardEvent<HTMLInputElement>;
  timeKeys(event, { value: "10:00", active, show, close, commit });
  return { show, close, commit, preventDefault, stopPropagation };
}

describe("shift arrows leave the clock to text selection", () => {
  it("lets the browser select when shift holds the arrow", () => {
    const up = press("ArrowUp", true, true);
    expect(up.show).toHaveBeenCalledTimes(0);
    expect(up.close).toHaveBeenCalledTimes(0);
    expect(up.commit).toHaveBeenCalledTimes(0);
    expect(up.preventDefault).toHaveBeenCalledTimes(0);
    expect(up.stopPropagation).toHaveBeenCalledTimes(0);
    const down = press("ArrowDown", false, true);
    expect(down.show).toHaveBeenCalledTimes(0);
    expect(down.close).toHaveBeenCalledTimes(0);
    expect(down.commit).toHaveBeenCalledTimes(0);
    expect(down.preventDefault).toHaveBeenCalledTimes(0);
    expect(down.stopPropagation).toHaveBeenCalledTimes(0);
  });

  it("steps a plain arrow down as before", () => {
    const down = press("ArrowDown", true, false);
    expect(down.preventDefault).toHaveBeenCalledTimes(1);
    expect(down.stopPropagation).toHaveBeenCalledTimes(1);
    expect(down.commit).toHaveBeenCalledTimes(1);
    expect(down.commit).toHaveBeenCalledWith("10:15");
    expect(down.show).toHaveBeenCalledTimes(0);
    expect(down.close).toHaveBeenCalledTimes(0);
  });
});
