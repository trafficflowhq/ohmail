/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createListTouch } from "../../src/touch/list-touch.js";
import { pointer, pullDown } from "./touch-world.js";

/*
 * A window blur mid-gesture ends both gestures where they stand: the row is back and its late lift fires no action,
 * the held pull is back with no request and no refresh. A gesture finished before the blur keeps its click handling.
 */

let detach: (() => void) | null = null;
let fixture: HTMLElement | null = null;
afterEach(() => {
  detach?.();
  detach = null;
  fixture?.remove();
  fixture = null;
  document.body.innerHTML = "";
});

function world() {
  const scroller = document.createElement("div");
  const row = document.createElement("div");
  row.dataset.id = "a";
  scroller.append(row);
  document.body.append(scroller);
  fixture = scroller;
  const store = createListTouch();
  const run = vi.fn();
  const fired = vi.fn();
  const left = { label: "Read", icon: "search" as const };
  store.sides("a", { left: { ...left, press: fired } });
  detach = store.attach(scroller, () => ({ off: false, pull: { busy: false, run } }), {
    swipe: true,
    pull: true,
  });
  return { store, row, run, fired };
}

describe("the window losing focus mid-gesture", () => {
  it("ends the swipe where it stands: the row is back, the late lift fires nothing, a fresh swipe still fires", () => {
    const w = world();
    w.row.dispatchEvent(pointer("pointerdown", { x: 200, y: 30 }, "touch", 1));
    w.row.dispatchEvent(pointer("pointermove", { x: 100, y: 30 }, "touch", 1));
    window.dispatchEvent(new Event("blur"));
    expect(w.store.pulledOf("a"), "the row went back the moment the window blurred").toBe(0);
    w.row.dispatchEvent(pointer("pointerup", { x: 100, y: 30 }, "touch", 1));
    expect(w.fired, "the late lift fired nothing").not.toHaveBeenCalled();
    /* A fresh uninterrupted swipe on the row afterwards still fires once. */
    w.row.dispatchEvent(pointer("pointerdown", { x: 200, y: 30 }, "touch", 1));
    w.row.dispatchEvent(pointer("pointermove", { x: 100, y: 30 }, "touch", 1));
    w.row.dispatchEvent(pointer("pointerup", { x: 100, y: 30 }, "touch", 1));
    expect(w.fired).toHaveBeenCalledTimes(1);
    expect(w.store.pulledOf("a")).toBe(0);
  });

  it("ends the held pull with no request, no refresh; an uninterrupted pull asks and runs once", () => {
    const w = world();
    const release = pullDown(fixture!, 170, { hold: true });
    expect(w.store.pullOf()).toBeGreaterThan(64);
    window.dispatchEvent(new Event("blur"));
    expect(w.store.pullOf(), "the pull went back the moment the window blurred").toBeNull();
    release();
    expect(w.store.askedOf(), "the blurred pull asked nothing").toBe(0);
    expect(w.run, "the blurred pull started no refresh").not.toHaveBeenCalled();
    /* A fresh uninterrupted pull afterwards still asks once and runs once. */
    pullDown(fixture!, 170);
    expect(w.store.askedOf()).toBe(1);
    expect(w.run).toHaveBeenCalledTimes(1);
  });
});
