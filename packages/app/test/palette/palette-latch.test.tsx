/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mountOvers } from "../overs/over-world.js";

/**
 * THE PALETTE LATCH: the opening key (mod+k) must survive being held down. A repeat that reaches
 * the open palette is consumed, never closing it; a repeat after the palette closed leaves it
 * closed; only a fresh press closes it from inside, or opens it from the page.
 */
const line = () => screen.getByRole("combobox");
/** A dispatch is false when preventDefault ran — the event was swallowed. */
const chord = (on: Element, repeat = false) => fireEvent.keyDown(on, { key: "k", ctrlKey: true, repeat });

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => cleanup());

describe("the palette latch", () => {
  it("a held key on the open line is consumed and keeps the palette; a fresh press closes it", () => {
    mountOvers(() => null);
    chord(document.body);
    expect(line()).toBeTruthy();
    expect(chord(line(), true)).toBe(false);
    expect(line()).toBeTruthy();
    expect(screen.getByRole("listbox")).toBeTruthy();
    chord(line());
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("a repeat after close leaves it closed; a fresh press on the page opens it", () => {
    mountOvers(() => null);
    chord(document.body);
    chord(line());
    expect(screen.queryByRole("combobox")).toBeNull();
    chord(document.body, true);
    expect(screen.queryByRole("combobox")).toBeNull();
    chord(document.body);
    expect(line()).toBeTruthy();
  });
});
