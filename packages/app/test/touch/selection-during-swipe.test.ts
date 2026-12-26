/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createListTouch } from "../../src/touch/list-touch.js";
import { NONE } from "../../src/host/index.js";
import { pointer } from "./touch-world.js";

/*
 * A selection can begin while the thumb is down: from the lift the row must fire nothing, and the same swipe without
 * a selection still fires its verb once.
 */

let attached: (() => void) | null = null;
afterEach(() => {
  attached?.();
  attached = null;
  document.body.innerHTML = "";
});

function world(live: { off: boolean }) {
  const scroller = document.createElement("div");
  const rowA = document.createElement("div");
  rowA.dataset.id = "a";
  scroller.append(rowA);
  document.body.append(scroller);
  const store = createListTouch();
  const firedA = vi.fn();
  store.sides("a", { left: { label: "Read", icon: "search" as const, press: firedA } });
  attached = store.attach(scroller, () => ({ off: live.off, pull: NONE }), { swipe: true, pull: false });
  return { scroller, rowA, store, firedA };
}

describe("a selection standing when the thumb lifts", () => {
  it("fires nothing when selection began during the swipe", () => {
    const live = { off: false };
    const w = world(live);
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 200, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 100, y: 40 }, "touch", 1));
    expect(w.store.pulledOf("a"), "the row is claimed and pulled before selection").toBeLessThan(0);
    live.off = true;
    w.scroller.dispatchEvent(pointer("pointerup", { x: 100, y: 40 }, "touch", 1));
    expect(w.firedA, "the row did not fire Read").not.toHaveBeenCalled();
    expect(w.store.pulledOf("a")).toBe(0);
    expect(w.store.trayOf("a")).toBe(false);
  });

  it("still fires the verb once when no selection stands", () => {
    const live = { off: false };
    const w = world(live);
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 200, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 100, y: 40 }, "touch", 1));
    expect(w.store.pulledOf("a"), "the row is claimed and pulled").toBeLessThan(0);
    w.scroller.dispatchEvent(pointer("pointerup", { x: 100, y: 40 }, "touch", 1));
    expect(w.firedA, "the row fired Read once").toHaveBeenCalledTimes(1);
    expect(w.store.pulledOf("a")).toBe(0);
  });
});
