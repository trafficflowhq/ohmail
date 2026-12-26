/** @vitest-environment jsdom */
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createListTouch } from "../../src/touch/list-touch.js";
import { pullDown } from "./touch-world.js";

/*
 * GESTURES OFF BEFORE THE LIFT: switching gestures off while a pull is held ends the pull where the finger leaves,
 * with no request and no spinner held, yet the press stays claimed and its closing click stays eaten. With
 * gestures on the whole way, the same pull asks once, as before.
 */

afterEach(cleanup);

function world() {
  const state = { off: false };
  const run = vi.fn();
  const store = createListTouch();
  const div = document.createElement("div");
  document.body.append(div);
  const detach = store.attach(div, () => ({ off: state.off, pull: { busy: false, run } }), {
    swipe: false,
    pull: true,
  });
  return { state, run, store, div, detach };
}

describe("a pull when the list turns gestures off before the lift", () => {
  it("ends the held pull where the finger leaves: no request, nothing asked", () => {
    const { state, run, store, div, detach } = world();
    const release = pullDown(div, 160, { hold: true });
    expect(store.pullOf()!).toBeGreaterThan(64);
    state.off = true;
    release();
    expect(store.pullOf()).toBeNull();
    expect(store.askedOf()).toBe(0);
    expect(run).not.toHaveBeenCalled();
    detach();
    div.remove();
  });

  it("still asks once when gestures stay on through the lift", () => {
    const { run, store, div, detach } = world();
    pullDown(div, 160);
    expect(store.askedOf()).toBe(1);
    expect(run).toHaveBeenCalledTimes(1);
    detach();
    div.remove();
  });
});
