/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createListTouch } from "../../src/touch/list-touch.js";
import { NONE } from "../../src/host/index.js";
import { pointer } from "./touch-world.js";

/*
 * A finger resting outside the list is not the list's press: when the second finger lands on a row while the first
 * still rests off-list, no swipe arms. A primary swipe on its own still moves the row and fires.
 */

let attached: (() => void) | null = null;
afterEach(() => {
  attached?.();
  attached = null;
  document.body.innerHTML = "";
});

function world() {
  const scroller = document.createElement("div");
  const rowA = document.createElement("div");
  rowA.dataset.id = "a";
  scroller.append(rowA);
  document.body.append(scroller);
  const store = createListTouch();
  const firedA = vi.fn();
  const left = { label: "Read", icon: "search" as const };
  store.sides("a", { left: { ...left, press: firedA } });
  attached = store.attach(scroller, () => ({ off: false, pull: NONE }), { swipe: true, pull: false });
  return { scroller, rowA, store, firedA };
}

/** A pointer event with its isPrimary flag set as a browser reports it. */
function press(type: string, at: { x: number; y: number }, id: number, isPrimary: boolean): Event {
  const event = pointer(type, at, "touch", id);
  Object.defineProperty(event, "isPrimary", { value: isPrimary });
  return event;
}

describe("a finger resting on the other pane while a second finger swipes", () => {
  it("arms no row: the resting finger is outside the list, so the second one moves nothing", () => {
    const w = world();
    /* The first finger comes down on the page outside the list and rests there. */
    document.body.dispatchEvent(press("pointerdown", { x: 300, y: 40 }, 1, true));
    /* The second finger lands on row a and drags; with no swipe active before it landed, no row is armed. */
    w.rowA.dispatchEvent(press("pointerdown", { x: 200, y: 40 }, 2, false));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 100, y: 40 }, "touch", 2));
    const recorded = w.store.pulledOf("a");
    w.scroller.dispatchEvent(pointer("pointerup", { x: 100, y: 40 }, "touch", 2));
    document.body.dispatchEvent(pointer("pointerup", { x: 300, y: 40 }, 1, true));
    expect(recorded, "the row never moved under the second finger").toBe(0);
    expect(w.firedA, "Read was never called").not.toHaveBeenCalled();
  });

  it("leaves a primary swipe on the row alone firing once at the same coordinates", () => {
    const w = world();
    w.rowA.dispatchEvent(press("pointerdown", { x: 200, y: 40 }, 1, true));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 100, y: 40 }, "touch", 1));
    expect(w.store.pulledOf("a"), "the row moved to the far side").toBe(-100);
    w.scroller.dispatchEvent(pointer("pointerup", { x: 100, y: 40 }, "touch", 1));
    expect(w.firedA).toHaveBeenCalledTimes(1);
    expect(w.store.pulledOf("a")).toBe(0);
  });
});
