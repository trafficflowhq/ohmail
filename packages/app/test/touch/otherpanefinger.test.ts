/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createListTouch } from "../../src/touch/list-touch.js";
import { NONE } from "../../src/host/index.js";
import { pointer } from "./touch-world.js";

/*
 * A second finger landing on the reading pane, outside the list, ends the swipe in flight and fires nothing;
 * a fresh swipe on the row afterwards still fires once.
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

describe("a second finger landing on the reading pane mid-swipe", () => {
  it("ends the swipe where it lands: the row is back and the release fires nothing", () => {
    const w = world();
    /* The first finger drags row a to the left; a second finger lands on the page outside the list. */
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 200, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 100, y: 40 }, "touch", 1));
    document.body.dispatchEvent(pointer("pointerdown", { x: 300, y: 40 }, "touch", 2));
    expect(w.store.pulledOf("a"), "the row went back the moment the other finger landed").toBe(0);
    w.scroller.dispatchEvent(pointer("pointerup", { x: 100, y: 40 }, "touch", 1));
    document.body.dispatchEvent(pointer("pointerup", { x: 300, y: 40 }, "touch", 2));
    expect(w.firedA, "the interrupted swipe fired nothing").not.toHaveBeenCalled();
  });

  it("leaves a fresh swipe on the row firing once after the interruption", () => {
    const w = world();
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 200, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 100, y: 40 }, "touch", 1));
    document.body.dispatchEvent(pointer("pointerdown", { x: 300, y: 40 }, "touch", 2));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 100, y: 40 }, "touch", 1));
    document.body.dispatchEvent(pointer("pointerup", { x: 300, y: 40 }, "touch", 2));
    /* A third finger swipes row a on its own. */
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 200, y: 40 }, "touch", 3));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 100, y: 40 }, "touch", 3));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 100, y: 40 }, "touch", 3));
    expect(w.firedA).toHaveBeenCalledTimes(1);
    expect(w.store.pulledOf("a")).toBe(0);
  });
});
