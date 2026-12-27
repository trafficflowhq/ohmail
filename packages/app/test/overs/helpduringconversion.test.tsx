/** @vitest-environment jsdom */
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mountOvers, press } from "./over-world.js";

/**
 * The key sheet stays open while the input method processes a key: a composing keydown is left to the
 * browser (no default prevented, no close), and an ordinary fresh `?` over the sheet still closes it.
 */
const sheet = () => screen.queryByRole("dialog", { name: /Keyboard shortcuts/ });

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => cleanup());

const openSheet = () => {
  mountOvers(() => null);
  act(() => press("?"));
  expect(sheet()).not.toBeNull();
  return screen.getByRole("button", { name: "Close" });
};

/** A `Process` keydown over the close button, mid-composition by either spelling. */
const pressComposing = (close: Element, init: { isComposing?: boolean; keyCode?: number }) => {
  const { keyCode, ...rest } = init;
  const event = new KeyboardEvent("keydown", {
    key: "Process",
    bubbles: true,
    cancelable: true,
    ...rest,
  });
  if (keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: keyCode });
  act(() => {
    close.dispatchEvent(event);
  });
  return event;
};

describe("a composing key over the key sheet", () => {
  it("leaves an isComposing Process key to the browser and stays open", () => {
    const close = openSheet();
    const event = pressComposing(close, { isComposing: true });
    expect(event.defaultPrevented).toBe(false);
    expect(sheet()).not.toBeNull();
  });

  it("leaves a keyCode-229 Process key to the browser and stays open", () => {
    const close = openSheet();
    const event = pressComposing(close, { keyCode: 229 });
    expect(event.defaultPrevented).toBe(false);
    expect(sheet()).not.toBeNull();
  });

  it("still closes on an ordinary fresh question mark over it", () => {
    const close = openSheet();
    act(() => press("?", {}, close));
    expect(sheet()).toBeNull();
  });
});
