/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { listenDrag } from "../../src/calendar/calendar-drag-target.js";

function setup() {
  const move = vi.fn();
  const end = vi.fn();
  const cancel = vi.fn();
  const escape = vi.fn();
  const touchmove = vi.fn();
  let detach = () => {};
  const cleanup = vi.fn(() => detach());
  detach = listenDrag(document, touchmove, { move, end, cancel, escape, cleanup });
  return { move, end, cleanup, detach: () => detach() };
}

/** Temporarily report a visibility state for the document, then put things back. */
function asVisibility(state: string, run: () => void) {
  const before = Object.getOwnPropertyDescriptor(document, "visibilityState");
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  try {
    run();
  } finally {
    if (before) Object.defineProperty(document, "visibilityState", before);
    else delete (document as { visibilityState?: string }).visibilityState;
  }
}

describe("a drag when the phone backgrounds the page", () => {
  it("hiding the page ends the drag, and the resumed page sees no move, no up and no second cleanup", () => {
    const { move, end, cleanup, detach } = setup();
    asVisibility("hidden", () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(cleanup).toHaveBeenCalledTimes(1);
    asVisibility("visible", () => {
      document.dispatchEvent(new Event("visibilitychange"));
      document.dispatchEvent(new Event("pointermove"));
      document.dispatchEvent(new Event("pointerup"));
      window.dispatchEvent(new Event("blur"));
    });
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(move).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
    detach();
  });

  it("a visible visibilitychange changes nothing, and after detach a hide never cleans up", () => {
    const { end, cleanup, detach } = setup();
    asVisibility("visible", () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(cleanup).not.toHaveBeenCalled();
    document.dispatchEvent(new Event("pointerup"));
    expect(end).toHaveBeenCalledTimes(1);
    detach();
    asVisibility("hidden", () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(cleanup).not.toHaveBeenCalled();
  });
});
