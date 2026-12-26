/** @vitest-environment jsdom */
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mountOvers, press } from "./over-world.js";

/**
 * Browser zoom keys keep the keyboard shortcuts sheet: the page zooms instead of the sheet taking the
 * key as its own dismissal.
 */
const sheet = () => screen.queryByRole("dialog", { name: /Keyboard shortcuts/ });

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => cleanup());

/** A key pressed over the sheet's close button, as the overlay hears it, with what became of it. */
function pressOnClose(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const close = screen.getByRole("button", { name: "Close" });
  const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    close.dispatchEvent(ev);
  });
  return ev;
}

describe("the key sheet, kept through browser zoom keys", () => {
  it("lets Ctrl with Shift and the plus key zoom, and stays open", () => {
    mountOvers(() => null);
    act(() => press("?"));
    const ev = pressOnClose("+", { ctrlKey: true, shiftKey: true });
    expect(ev.defaultPrevented).toBe(false);
    expect(sheet()).not.toBeNull();
  });

  it("lets Meta and the minus key zoom, and stays open", () => {
    mountOvers(() => null);
    act(() => press("?"));
    const ev = pressOnClose("-", { metaKey: true });
    expect(ev.defaultPrevented).toBe(false);
    expect(sheet()).not.toBeNull();
  });

  it("lets Ctrl and 0 reset the zoom, and stays open", () => {
    mountOvers(() => null);
    act(() => press("?"));
    const ev = pressOnClose("0", { ctrlKey: true });
    expect(ev.defaultPrevented).toBe(false);
    expect(sheet()).not.toBeNull();
  });

  it("still cancels and dismisses on a bare e", () => {
    mountOvers(() => null);
    act(() => press("?"));
    const ev = pressOnClose("e");
    expect(ev.defaultPrevented).toBe(true);
    expect(sheet()).toBeNull();
  });
});
