/** @vitest-environment jsdom */
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mountOvers, press } from "./over-world.js";

/**
 * Releasing Shift before the question mark key leaves the same physical key repeating another character
 * (a slash on one keyboard, an ess-tsett on another). Each such repeat must leave the sheet standing;
 * only a fresh press closes it.
 */
const sheet = () => screen.queryByRole("dialog", { name: /Keyboard shortcuts/ });

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => cleanup());

describe("the key sheet through a repeat of another character from the question key", () => {
  it("stays open while the released-shift repeats of / and ß land", () => {
    mountOvers(() => null);
    act(() => press("?"));
    expect(sheet()).not.toBeNull();
    const close = screen.getByRole("button", { name: "Close" });
    act(() => press("/", { repeat: true, shiftKey: false }, close));
    expect(sheet()).not.toBeNull();
    act(() => press("ß", { repeat: true, shiftKey: false }, close));
    expect(sheet()).not.toBeNull();
  });

  it("closes on a fresh repeat-less slash pressed over it", () => {
    mountOvers(() => null);
    act(() => press("?"));
    expect(sheet()).not.toBeNull();
    const close = screen.getByRole("button", { name: "Close" });
    act(() => press("/", {}, close));
    expect(sheet()).toBeNull();
  });
});
