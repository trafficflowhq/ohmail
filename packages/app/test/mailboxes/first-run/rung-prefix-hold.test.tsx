/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import type { KeyboardEvent } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { usePlaceKey } from "../../../src/mailboxes/first-run/place-key.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** One key press as the hook reads it, with the repeat flag the browser sets when a key is held. */
function pressOf(key: string, repeat: boolean) {
  const preventDefault = vi.fn();
  const event = {
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    repeat,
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
  const press = (key: string, repeat = false) => {
    const one = pressOf(key, repeat);
    return { place: result.current(one.event), preventDefault: one.preventDefault };
  };
  return { clock, press };
}

it("a held s repeats without ending the prefix: r still lands after it", () => {
  const { clock, press } = clockAndHand();
  clock.at = 10000;
  expect(press("s").place).toBe("first");

  clock.at = 10500;
  const held = press("s", true);
  expect(held.place).toBeUndefined();
  expect(held.preventDefault).not.toHaveBeenCalled();

  clock.at = 10700;
  const reads = press("r");
  expect(reads.place).toMatchObject({ to: "reads" });
  expect(reads.preventDefault).toHaveBeenCalled();
});

it("a held s keeps the prefix while a later key stays in time", () => {
  const { clock, press } = clockAndHand();
  clock.at = 10000;
  press("s");
  clock.at = 10500;
  press("s", true);
  clock.at = 11200;
  const late = press("r");
  expect(late.place).toBeUndefined();
  expect(late.preventDefault).not.toHaveBeenCalled();
});
