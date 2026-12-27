/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { listenDrag } from "../../src/calendar/calendar-drag-target.js";

function setup() {
  const move = vi.fn();
  const end = vi.fn();
  const cancel = vi.fn();
  const escape = vi.fn();
  let detach = () => {};
  const cleanup = vi.fn(() => detach());
  detach = listenDrag(document, null, { move, end, cancel, escape, cleanup });
  return { move, end, cleanup, detach: () => detach() };
}

describe("a drag when the browser parks the page", () => {
  it("pagehide ends the drag, and the restored page's next pointer sequence finds nothing", () => {
    const { move, end, cleanup } = setup();
    window.dispatchEvent(new Event("pagehide"));
    expect(cleanup).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("pageshow"));
    document.dispatchEvent(new Event("pointermove"));
    document.dispatchEvent(new Event("pointerup"));
    window.dispatchEvent(new Event("blur"));
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(move).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
  });

  it("pointer events still reach their handlers, and after detach a page hide does not clean up", () => {
    const { move, end, cleanup, detach } = setup();
    document.dispatchEvent(new Event("pointermove"));
    document.dispatchEvent(new Event("pointerup"));
    expect(move).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);
    detach();
    window.dispatchEvent(new Event("pagehide"));
    expect(cleanup).not.toHaveBeenCalled();
  });
});
