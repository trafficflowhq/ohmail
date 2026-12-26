/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createListTouch } from "../../src/touch/list-touch.js";
import { NONE } from "../../src/host/index.js";
import { pointer } from "./touch-world.js";

/*
 * Two thumbs on one list: the second thumb landing on another row ends the swipe in flight and fires nothing;
 * a fresh press afterwards still swipes the row it lands on, once.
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
  const rowB = document.createElement("div");
  rowB.dataset.id = "b";
  scroller.append(rowA, rowB);
  document.body.append(scroller);
  const store = createListTouch();
  const firedA = vi.fn();
  const firedB = vi.fn();
  const left = { label: "Read", icon: "search" as const };
  store.sides("a", { left: { ...left, press: firedA } });
  store.sides("b", { left: { ...left, press: firedB } });
  attached = store.attach(scroller, () => ({ off: false, pull: NONE }), { swipe: true, pull: false });
  return { scroller, rowA, rowB, store, firedA, firedB };
}

describe("a second thumb landing on another row mid-swipe", () => {
  it("fires nothing, and both rows are back at rest", () => {
    const w = world();
    /* The first thumb drags row a to the left. */
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 200, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 180, y: 40 }, "touch", 1));
    /* The second thumb lands on row b and drags it, then lifts; the first thumb lifts too. */
    w.rowB.dispatchEvent(pointer("pointerdown", { x: 200, y: 40 }, "touch", 2));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 180, y: 40 }, "touch", 2));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 100, y: 40 }, "touch", 2));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 100, y: 40 }, "touch", 2));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 180, y: 40 }, "touch", 1));
    expect(w.firedA, "the first thumb's row fired nothing").not.toHaveBeenCalled();
    expect(w.firedB, "the second thumb fired nothing").not.toHaveBeenCalled();
    expect(w.store.pulledOf("a")).toBe(0);
    expect(w.store.pulledOf("b")).toBe(0);
    expect(w.store.trayOf("a")).toBe(false);
    expect(w.store.trayOf("b")).toBe(false);
  });

  it("leaves a fresh press on row b working, once", () => {
    const w = world();
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 200, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 180, y: 40 }, "touch", 1));
    w.rowB.dispatchEvent(pointer("pointerdown", { x: 200, y: 40 }, "touch", 2));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 180, y: 40 }, "touch", 2));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 100, y: 40 }, "touch", 2));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 100, y: 40 }, "touch", 2));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 180, y: 40 }, "touch", 1));
    /* A third finger swipes row b on its own. */
    w.rowB.dispatchEvent(pointer("pointerdown", { x: 200, y: 40 }, "touch", 3));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 180, y: 40 }, "touch", 3));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 100, y: 40 }, "touch", 3));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 100, y: 40 }, "touch", 3));
    expect(w.firedB).toHaveBeenCalledTimes(1);
    expect(w.firedA).not.toHaveBeenCalled();
    expect(w.store.pulledOf("b")).toBe(0);
  });
});
