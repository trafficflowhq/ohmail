// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useStreamMarker } from "../../src/stream/use-stream-marker.js";

let frame: (() => void) | null = null;

/** A port at the top: one card, one button beside it, both with a zero rect. */
function freshPort(): HTMLElement {
  const port = document.createElement("div");
  Object.defineProperty(port, "clientHeight", { value: 600, configurable: true });
  Object.defineProperty(port, "scrollHeight", { value: 2400, configurable: true });
  Object.defineProperty(port, "scrollTop", { value: 0, writable: true, configurable: true });
  const card = document.createElement("div");
  card.setAttribute("data-stream-item", "b");
  port.appendChild(card);
  port.appendChild(document.createElement("button"));
  document.body.appendChild(port);
  return port;
}

function mountOn(port: HTMLElement) {
  frame = null;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frame = callback as () => void;
    return 1;
  });
  vi.spyOn(performance, "now").mockReturnValue(5000);
  return renderHook(() => useStreamMarker(port, "a"));
}

/** Press a key on the button, move the stream 80 px, and run the frame the scroll asked for. */
function pressAndScroll(port: HTMLElement, init: KeyboardEventInit): void {
  const button = port.querySelector("button");
  if (!button) throw new Error("no button");
  button.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
  Object.defineProperty(port, "scrollTop", { value: 80, writable: true, configurable: true });
  port.dispatchEvent(new Event("scroll"));
  act(() => frame?.());
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

it("keeps the marker on the panel's letter when a button press scrolls the stream", () => {
  const port = freshPort();
  const { result } = mountOn(port);
  expect(result.current).toBe("a");
  pressAndScroll(port, { key: " " });
  expect(result.current).toBe("a");
});

it("lets the marker leave the panel's letter on a jump to an end", () => {
  const port = freshPort();
  const { result } = mountOn(port);
  expect(result.current).toBe("a");
  pressAndScroll(port, { key: "ArrowDown", ctrlKey: true });
  expect(result.current).toBe("b");
});

it("still counts a plain page key as a hand on the stream", () => {
  const port = freshPort();
  const { result } = mountOn(port);
  expect(result.current).toBe("a");
  pressAndScroll(port, { key: "PageDown" });
  expect(result.current).toBe("b");
});
