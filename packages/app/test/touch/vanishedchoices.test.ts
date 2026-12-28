/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createListTouch } from "../../src/touch/list-touch.js";
import type { RowSides } from "../../src/touch/contract.js";
import { NONE } from "../../src/host/index.js";
import { pointer } from "./touch-world.js";

/*
 * The letter leaves before the finger lifts: a swipe whose row and sides were dropped mid-gesture must not act on
 * the id once the letter comes back. The gesture keeps its own read, but a returning id is a fresh start.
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
  const sides: RowSides = {
    right: { label: "Read", icon: "search" as const, press: firedA },
    tray: { label: "Choose", choices: [] },
  };
  let drop = store.sides("a", sides);
  attached = store.attach(scroller, () => ({ off: false, pull: NONE }), { swipe: true, pull: false });
  return { scroller, rowA, store, firedA, sides, drop: () => drop() };
}

describe("a swipe that lifts where its letter has gone", () => {
  it("acts on nothing when the row and its verbs left before the lift", () => {
    const w = world();
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 80, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 260, y: 40 }, "touch", 1));
    w.drop();
    w.rowA.remove();
    w.scroller.dispatchEvent(pointer("pointerup", { x: 260, y: 40 }, "touch", 1));
    w.scroller.append(w.rowA);
    w.store.sides("a", w.sides);
    expect(w.store.trayOf("a"), "no tray opens on the returning letter").toBe(false);
    expect(w.store.pulledOf("a")).toBe(0);
    expect(w.firedA).not.toHaveBeenCalled();
  });

  it("opens the tray when the row and its verbs stayed under the finger", () => {
    const w = world();
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 80, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 260, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 260, y: 40 }, "touch", 1));
    expect(w.store.trayOf("a")).toBe(true);
    expect(w.firedA).not.toHaveBeenCalled();
  });
});
