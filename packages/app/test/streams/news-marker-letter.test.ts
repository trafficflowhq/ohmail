// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { UI_ZOOM_VAR } from "@ohmail/app-logic/geometry";
import { useStreamMarker } from "../../src/stream/use-stream-marker.js";

let stamp: string | null = null;

/** A port with two cards; the stamp multiplies every rect top so rects land in viewport px. */
function portWithCards(z: number): HTMLElement {
  stamp = document.documentElement.style.getPropertyValue(UI_ZOOM_VAR);
  document.documentElement.style.setProperty(UI_ZOOM_VAR, String(z));
  const port = document.createElement("div");
  Object.defineProperty(port, "clientHeight", { value: 600, configurable: true });
  Object.defineProperty(port, "scrollTop", { value: 300, configurable: true });
  Object.defineProperty(port, "scrollHeight", { value: 2400, configurable: true });
  port.getBoundingClientRect = () => new DOMRect(0, 50 * z, 100, 600);
  const cards: Array<[string, number]> = [
    ["a", (50 - 100) * z],
    ["b", (50 + 180) * z],
  ];
  for (const [name, top] of cards) {
    const card = document.createElement("div");
    card.setAttribute("data-stream-item", name);
    card.getBoundingClientRect = () => new DOMRect(0, top, 100, 40);
    port.appendChild(card);
  }
  return port;
}

afterEach(() => {
  cleanup();
  if (stamp === null) document.documentElement.style.removeProperty(UI_ZOOM_VAR);
  else document.documentElement.style.setProperty(UI_ZOOM_VAR, stamp);
  stamp = null;
});

it("marks the later card at a larger text size, the card the line reaches in the page's own pixels", () => {
  const port = portWithCards(1.25);
  const { result } = renderHook(() => useStreamMarker(port, null));
  expect(result.current).toBe("b");
});

it("marks the same later card at the default text size", () => {
  const port = portWithCards(1);
  const { result } = renderHook(() => useStreamMarker(port, null));
  expect(result.current).toBe("b");
});
