/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createListTouch } from "../../src/touch/list-touch.js";
import type { RowSides } from "../../src/touch/contract.js";
import { NONE } from "../../src/host/index.js";
import { pointer } from "./touch-world.js";

/*
 * The list refreshes while a swipe is under way: the same letter returns in a fresh row before the lift. The fresh
 * row's verbs are not this press's to act: neither its right nor its tray may fire on the returning id. Only the
 * row the finger came down on can act, wherever the verbs came from since.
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
  const sidesOf = (press: () => void): RowSides => ({
    right: { label: "Read", icon: "search" as const, press },
    tray: { label: "Choose", choices: [] },
  });
  attached = store.attach(scroller, () => ({ off: false, pull: NONE }), { swipe: true, pull: false });
  return { scroller, rowA, store, sidesOf };
}

/** The row under the thumb is replaced by a fresh element of the same id, as a refreshed list does. */
function replaceRow(scroller: HTMLElement, old: HTMLElement): void {
  const fresh = document.createElement("div");
  fresh.dataset.id = "a";
  scroller.append(fresh);
  old.remove();
}

describe("a swipe that lifts where its row was replaced", () => {
  it("presses neither the old nor the fresh row's right when the row changed under the thumb", () => {
    const w = world();
    const firedOld = vi.fn();
    const drop = w.store.sides("a", w.sidesOf(firedOld));
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 80, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 180, y: 40 }, "touch", 1));
    drop();
    const firedNew = vi.fn();
    replaceRow(w.scroller, w.rowA);
    w.store.sides("a", w.sidesOf(firedNew));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 180, y: 40 }, "touch", 1));
    expect(firedOld, "the row that left presses nothing").not.toHaveBeenCalled();
    expect(firedNew, "the returning row's right is not this press's").not.toHaveBeenCalled();
    expect(w.store.pulledOf("a")).toBe(0);
  });

  it("opens no tray of the fresh row when the letter returned past the tray mark", () => {
    const w = world();
    const drop = w.store.sides("a", w.sidesOf(vi.fn()));
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 80, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 260, y: 40 }, "touch", 1));
    drop();
    replaceRow(w.scroller, w.rowA);
    w.store.sides("a", w.sidesOf(vi.fn()));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 260, y: 40 }, "touch", 1));
    expect(w.store.trayOf("a"), "no tray opens on the returning row").toBe(false);
  });

  it("acts on the fresh verbs when the same row stayed under the finger", () => {
    const w = world();
    const firedOld = vi.fn();
    const drop = w.store.sides("a", w.sidesOf(firedOld));
    w.rowA.dispatchEvent(pointer("pointerdown", { x: 80, y: 40 }, "touch", 1));
    w.scroller.dispatchEvent(pointer("pointermove", { x: 180, y: 40 }, "touch", 1));
    drop();
    const firedNew = vi.fn();
    w.store.sides("a", w.sidesOf(firedNew));
    w.scroller.dispatchEvent(pointer("pointerup", { x: 180, y: 40 }, "touch", 1));
    expect(firedNew, "the row that stayed acts on its latest verbs").toHaveBeenCalledTimes(1);
    expect(firedOld).not.toHaveBeenCalled();
  });
});
