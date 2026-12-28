// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useStreamMarker } from "../../src/stream/use-stream-marker.js";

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

/** Mount on "a", send one wheel gesture over the port, choose "b" at once, and read the marker. */
function markerAfterWheel(port: HTMLElement, init: WheelEventInit): string | null {
  vi.spyOn(performance, "now").mockReturnValue(5000);
  const { result, rerender } = renderHook(({ panel }: { panel: string }) => useStreamMarker(port, panel), {
    initialProps: { panel: "a" },
  });
  expect(result.current).toBe("a");
  act(() => {
    port.dispatchEvent(new WheelEvent("wheel", init));
  });
  rerender({ panel: "b" });
  return result.current;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

it("moves the marker to the next letter chosen after a zoom wheel", () => {
  expect(markerAfterWheel(freshPort(), { ctrlKey: true, deltaY: -1 })).toBe("b");
});

it("moves the marker to the next letter chosen after a sideways trackpad gesture", () => {
  expect(markerAfterWheel(freshPort(), { deltaX: 12 })).toBe("b");
});

it("keeps the marker on the panel's letter right after a plain reading wheel", () => {
  expect(markerAfterWheel(freshPort(), { deltaY: 20 })).toBe("a");
});
