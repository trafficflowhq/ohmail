/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import type { KeyboardEvent } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { usePlaceKey } from "../../../src/mailboxes/first-run/place-key.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** One key press as the hook reads it: plain fields, the guards silent, and a spy on prevention. */
function pressOf(key: string) {
  const preventDefault = vi.fn();
  const event = {
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    keyCode: 0,
    nativeEvent: { isComposing: false },
    preventDefault,
  } as unknown as KeyboardEvent;
  return { event, preventDefault };
}

/** A hooked clock and a pressing hand: `clock.at` is what Date.now answers; `press` drives the hook. */
function clockAndHand() {
  const clock = { at: 0 };
  vi.spyOn(Date, "now").mockImplementation(() => clock.at);
  const { result } = renderHook(() => usePlaceKey());
  const press = (key: string) => {
    const one = pressOf(key);
    return { place: result.current(one.event), preventDefault: one.preventDefault };
  };
  return { clock, press };
}

it("a clock that went backwards is not in time: after s at 10000, x at 5000 stays unhandled", () => {
  const { clock, press } = clockAndHand();
  clock.at = 10000;
  expect(press("s").place).toBe("first");

  clock.at = 5000;
  const back = press("x");
  expect(back.place).toBeUndefined();
  expect(back.preventDefault).not.toHaveBeenCalled();

  clock.at = 10000;
  expect(press("s").place).toBe("first");

  clock.at = 5000;
  const again = press("o");
  expect(again.place).toMatchObject({ to: "ohbox" });
  expect(again.preventDefault).toHaveBeenCalled();
});

it("s and r hold in time at no gap and at 1199 ms, and let go at 1200", () => {
  const { clock, press } = clockAndHand();
  for (const gap of [0, 1199]) {
    clock.at = 30000;
    press("s");
    clock.at = 30000 + gap;
    expect(press("r").place).toMatchObject({ to: "reads" });
  }

  clock.at = 30000;
  press("s");
  clock.at = 31200;
  const late = press("r");
  expect(late.place).toBeUndefined();
  expect(late.preventDefault).not.toHaveBeenCalled();
});
