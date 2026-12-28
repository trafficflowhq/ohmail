/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { browserPosture } from "../../src/host/browser/posture-window.js";
import { NONE } from "../../src/host/index.js";

/** A stand-in foldable window with a horizontal fold across the middle, two stacked panes. */
function stand() {
  const viewport = {
    segments: [new DOMRect(0, 0, 800, 390), new DOMRect(0, 410, 800, 390)] as DOMRectReadOnly[],
  };
  const browser = Object.assign(new EventTarget(), {
    navigator: {},
    viewport,
  }) as unknown as Window;
  const fold = browserPosture(browser);
  if (fold === NONE) throw new Error("a stand-in window with panes must have a fold reading");
  return { browser, viewport, fold };
}

describe("the fold signal after a cached page returns", () => {
  it("delivers the unfolded reading once when the restored page reports no segments", () => {
    const { browser, viewport, fold } = stand();
    /* The snapshot last delivered, initialized once before subscribing. */
    let delivered = fold.read();
    const heard = vi.fn(() => {
      delivered = fold.read();
    });
    const stop = fold.subscribe(heard);
    expect(delivered.hasFold).toBe(true);

    viewport.segments = [];
    /* A page shown that was not restored from the cache is not a return. */
    browser.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }));
    expect(heard).toHaveBeenCalledTimes(0);

    browser.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(delivered).toEqual({ hasFold: false, folds: [] });

    stop();
    browser.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
