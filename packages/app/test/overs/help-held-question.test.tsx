/** @vitest-environment jsdom */
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mountOvers, press } from "./over-world.js";

/**
 * The key sheet survives the first auto-repeat of the opening key: a person holding `?` keeps help open until
 * they release it, and a fresh `?` still closes.
 */
const sheet = () => screen.queryByRole("dialog", { name: /Keyboard shortcuts/ });

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => cleanup());

describe("the key sheet, held through a repeated opening key", () => {
  it("stays open while the opening question mark repeats", () => {
    mountOvers(() => null);
    act(() => press("?"));
    expect(sheet()).not.toBeNull();
    const close = screen.getByRole("button", { name: "Close" });
    act(() => press("?", { repeat: true, shiftKey: true }, close));
    expect(sheet()).not.toBeNull();
  });

  it("closes on a fresh question mark pressed over it", () => {
    mountOvers(() => null);
    act(() => press("?"));
    expect(sheet()).not.toBeNull();
    const close = screen.getByRole("button", { name: "Close" });
    act(() => press("?", {}, close));
    expect(sheet()).toBeNull();
  });
});
