/** @vitest-environment jsdom */
/**
 * A list stays reachable when the page pans above the keyboard: its room starts at the visible edge
 * of the page, not at the top of the document, so its first rows never stand above the screen.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAtField } from "../../src/base/Overlays/suggestion-place.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

/** A card of 280 by 240 at its field, the page panned so the visual viewport starts at `top`. */
function stand(top: number, fieldY: number) {
  const layer = document.createElement("div");
  const card = document.createElement("div");
  const field = document.createElement("input");
  layer.append(card);
  document.body.append(layer);
  Object.defineProperty(card, "offsetWidth", { value: 280 });
  Object.defineProperty(card, "offsetHeight", { value: 240 });
  layer.getBoundingClientRect = () => new DOMRect(0, 0, 390, 800);
  field.getBoundingClientRect = () => new DOMRect(30, fieldY, 280, 40);
  const sight = new EventTarget() as EventTarget & { offsetTop: number; height: number };
  sight.offsetTop = top;
  sight.height = 300;
  vi.stubGlobal("visualViewport", sight);
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 800);
  const ref = { current: card };
  renderHook(() => useAtField(ref, { anchor: field }));
  return { card, field, sight };
}

describe("a list when the page pans above the keyboard", () => {
  it("stands at the visible edge of the page, opening upwards from the field", () => {
    const { card } = stand(300, 440);
    expect(card.style.top).toBe("308px");
    expect(card.style.maxHeight).toBe("126px");
    expect(Number.parseFloat(card.style.top) + Number.parseFloat(card.style.maxHeight)).toBe(434);
  });

  it("opens downwards again once the page is panned back to its top", () => {
    const { card, field, sight } = stand(300, 440);
    expect(card.dataset.up).toBe("");
    sight.offsetTop = 0;
    field.getBoundingClientRect = () => new DOMRect(30, 40, 280, 40);
    sight.dispatchEvent(new Event("scroll"));
    expect(card.style.top).toBe("86px");
    expect(card.style.maxHeight).toBe("206px");
    expect(card.dataset.up).toBeUndefined();
  });
});
