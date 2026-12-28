// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useStreamMarker } from "../../src/stream/use-stream-marker.js";

/** A finger position as the touch events carry it. */
type Finger = { clientX: number; clientY: number };

/** A port at the top with one card in it, a zero rect. */
function freshPort(): HTMLElement {
  const port = document.createElement("div");
  Object.defineProperty(port, "clientHeight", { value: 600, configurable: true });
  Object.defineProperty(port, "scrollHeight", { value: 2400, configurable: true });
  Object.defineProperty(port, "scrollTop", { value: 0, writable: true, configurable: true });
  const card = document.createElement("div");
  card.setAttribute("data-stream-item", "b");
  port.appendChild(card);
  document.body.appendChild(port);
  return port;
}

/** A touch event carrying the given fingers, as jsdom has no Touch constructor to build one with. */
function touch(type: string, fingers: Finger[]): Event {
  return Object.assign(new Event(type), { touches: fingers });
}

/** Mount on "a", tap with one finger down at (10, 100) and the given moves, choose "b" at once, and read the marker. */
function markerAfterTap(port: HTMLElement, moves: Finger[][]): string | null {
  vi.spyOn(performance, "now").mockReturnValue(5000);
  const { result, rerender } = renderHook(({ panel }: { panel: string }) => useStreamMarker(port, panel), {
    initialProps: { panel: "a" },
  });
  expect(result.current).toBe("a");
  act(() => {
    port.dispatchEvent(touch("touchstart", [{ clientX: 10, clientY: 100 }]));
    for (const fingers of moves) {
      port.dispatchEvent(touch("touchmove", fingers));
    }
    port.dispatchEvent(touch("touchend", []));
  });
  rerender({ panel: "b" });
  return result.current;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

it("moves the marker to the letter chosen after a tap with two pixels of drift", () => {
  expect(markerAfterTap(freshPort(), [[{ clientX: 10, clientY: 98 }]])).toBe("b");
});

it("moves the marker to the letter chosen after a sideways tap", () => {
  expect(markerAfterTap(freshPort(), [[{ clientX: 80, clientY: 101 }]])).toBe("b");
});

it("moves the marker to the letter chosen after a pinch", () => {
  expect(
    markerAfterTap(freshPort(), [
      [
        { clientX: 10, clientY: 70 },
        { clientX: 20, clientY: 130 },
      ],
    ]),
  ).toBe("b");
});

it("keeps the marker on the panel's letter right after a real finger travel", () => {
  expect(markerAfterTap(freshPort(), [[{ clientX: 10, clientY: 60 }]])).toBe("a");
});

it("keeps the marker on the panel's letter after a slanted travel that scrolled the stream", () => {
  expect(markerAfterTap(freshPort(), [[{ clientX: 100, clientY: 20 }]])).toBe("a");
});
