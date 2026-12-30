/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { UI_ZOOM_VAR } from "@ohmail/app-logic/geometry";
import { createListTouch } from "../../src/touch/list-touch.js";
import { NONE } from "../../src/host/index.js";

/*
 * A pull at the list's top is read in the page's px, the same px the room it draws is drawn in, so under a larger
 * text size the finger and the room it opens agree.
 */

let detach: (() => void) | null = null;
afterEach(() => {
  detach?.();
  detach = null;
  document.body.innerHTML = "";
  document.documentElement.style.removeProperty(UI_ZOOM_VAR);
});

/** A finger `dy` px down in the window at the given text-size zoom, and how far the list is drawn down. */
function pulledDown(zoom: number | null, dy: number): number {
  document.documentElement.style.setProperty(UI_ZOOM_VAR, String(zoom ?? 1));
  const scroller = document.createElement("div");
  document.body.append(scroller);
  const store = createListTouch();
  detach = store.attach(scroller, () => ({ off: false, pull: NONE }), { swipe: false, pull: true });
  const touch = (type: string, y: number | null): Event => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "touches", {
      value: y === null ? [] : [{ clientX: 100, clientY: y, identifier: 1 }],
    });
    return event;
  };
  scroller.dispatchEvent(touch("touchstart", 200));
  scroller.dispatchEvent(touch("touchmove", 200 + dy));
  const down = store.pullOf();
  scroller.dispatchEvent(touch("touchend", null));
  expect(down, "the list was drawn down while the finger held it").not.toBeNull();
  return down!;
}

describe("a pull under a larger text size", () => {
  it("opens the room a hundred pixels of finger open at the full text size", () => {
    expect(pulledDown(null, 100)).toBeCloseTo(48.4, 10);
  });

  it("at one and a half, opens the same room with a hundred and fifty px of finger in the window", () => {
    expect(pulledDown(1.5, 150)).toBeCloseTo(48.4, 10);
  });
});
