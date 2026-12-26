/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createListTouch } from "../../src/touch/list-touch.js";
import { NONE } from "../../src/host/index.js";
import { pointer } from "./touch-world.js";

/*
 * The last move is not the last word: a thumb that drags far out and pulls back before it lifts must be judged at
 * where it lifts. Only an already claimed row and a plain release are re-read; nothing else moves.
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

describe("a thumb pulling back before it releases", () => {
  it("fires nothing when the lift lands back inside the fire distance", () => {
    const w = world();
    /* Down at 200, out to 100 (past the fire distance), lift back at 125: 75 px is short. */
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 200, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 100, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 125, y: 40 }, "touch", 1));
    expect(w.firedA, "the row fired nothing").not.toHaveBeenCalled();
    expect(w.store.pulledOf("a")).toBe(0);
  });

  it("fires once when the lift lands back at the fire distance", () => {
    const w = world();
    /* Down at 200, out to 100, back to 125, lift at 124: 76 px holds. */
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 200, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 100, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 125, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 124, y: 40 }, "touch", 1));
    expect(w.firedA).toHaveBeenCalledTimes(1);
    expect(w.store.pulledOf("a")).toBe(0);
  });

  it("fires once when the thumb lifts where its last move was", () => {
    const w = world();
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 200, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 100, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 100, y: 40 }, "touch", 1));
    expect(w.firedA).toHaveBeenCalledTimes(1);
    expect(w.store.pulledOf("a")).toBe(0);
  });
});
