/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listenDrag } from "../../src/calendar/calendar-drag-target.js";

const savedWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
const savedHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { value: 1024, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", { value: 768, configurable: true, writable: true });
});

afterEach(() => {
  if (savedWidth) Object.defineProperty(window, "innerWidth", savedWidth);
  if (savedHeight) Object.defineProperty(window, "innerHeight", savedHeight);
});

function setup() {
  const move = vi.fn();
  const end = vi.fn();
  const cancel = vi.fn();
  const escape = vi.fn();
  let detach = () => {};
  const cleanup = vi.fn(() => detach());
  detach = listenDrag(document, null, { move, end, cancel, escape, cleanup });
  return { end, cleanup, detach: () => detach() };
}

describe("a drag whose window changes size", () => {
  it("a width change ends the drag at once, so a late release finds nothing", () => {
    const { end, cleanup } = setup();
    window.innerWidth = 500;
    window.dispatchEvent(new Event("resize"));
    expect(cleanup).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event("pointerup"));
    window.dispatchEvent(new Event("blur"));
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(end).not.toHaveBeenCalled();
  });

  it("a height-only resize keeps the drag until release", () => {
    const { end, cleanup, detach } = setup();
    window.innerHeight = 400;
    window.dispatchEvent(new Event("resize"));
    expect(cleanup).not.toHaveBeenCalled();
    document.dispatchEvent(new Event("pointerup"));
    expect(end).toHaveBeenCalledTimes(1);
    expect(cleanup).not.toHaveBeenCalled();
    detach();
    window.innerWidth = 500;
    window.dispatchEvent(new Event("resize"));
    expect(cleanup).not.toHaveBeenCalled();
  });
});
