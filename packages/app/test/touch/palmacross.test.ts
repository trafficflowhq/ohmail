/** @vitest-environment jsdom */
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createListTouch } from "../../src/touch/list-touch.js";
import { pointer, pullDown } from "./touch-world.js";

/*
 * A second finger landing on the reading pane, outside the list, ends a held pull: the list is back where it
 * started and the lift asks nothing. A mouse press beside the list is no second finger: the pull stays armed.
 */

afterEach(cleanup);

function world() {
  const run = vi.fn();
  const store = createListTouch();
  const div = document.createElement("div");
  document.body.append(div);
  const detach = store.attach(div, () => ({ off: false, pull: { busy: false, run } }), {
    swipe: false,
    pull: true,
  });
  return { run, store, div, detach };
}

describe("a second finger landing on the other pane mid-pull", () => {
  it("cancels the held pull: the lift asks and runs nothing", () => {
    const { run, store, div, detach } = world();
    const release = pullDown(div, 170, { hold: true });
    expect(store.pullOf()!).toBeGreaterThan(64);
    document.body.dispatchEvent(pointer("pointerdown", { x: 300, y: 40 }, "touch", 2));
    const saved = store.pullOf();
    release();
    expect([saved, store.askedOf(), run.mock.calls.length]).toEqual([null, 0, 0]);
    detach();
    div.remove();
  });

  it("leaves the pull armed under a mouse press beside the list", () => {
    const { run, store, div, detach } = world();
    const release = pullDown(div, 170, { hold: true });
    expect(store.pullOf()!).toBeGreaterThan(64);
    document.body.dispatchEvent(pointer("pointerdown", { x: 300, y: 40 }, "mouse", 2));
    const saved = store.pullOf();
    release();
    expect(saved).toBeGreaterThan(64);
    expect(store.askedOf()).toBe(1);
    expect(run).toHaveBeenCalledTimes(1);
    detach();
    div.remove();
  });
});
