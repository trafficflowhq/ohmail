/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOverlayEscape } from "../src/base/Overlays/overlay-escape.js";

/** A mounted div for the box ref; the caller removes it after the case. */
function mountBox(): { box: ReturnType<typeof createRef<HTMLDivElement>>; div: HTMLDivElement } {
  const box = createRef<HTMLDivElement>();
  const div = document.createElement("div");
  document.body.append(div);
  box.current = div;
  return { box, div };
}

/** Escape on `target`, bubbles and cancelable, marked as a held-key repeat or a fresh press. */
function pressEscape(target: EventTarget, repeat: boolean): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
    repeat,
  });
  target.dispatchEvent(event);
  return event;
}

describe("useOverlayEscape with a held Escape", () => {
  afterEach(() => {
    cleanup();
    for (const div of document.body.querySelectorAll("div")) div.remove();
  });

  it("closes the newest layer once on the fresh press; repeats only keep the key from the page", () => {
    const closeA = vi.fn();
    const closeB = vi.fn();
    const a = mountBox();
    const b = mountBox();
    const { rerender } = renderHook(
      ({ showB }) => {
        useOverlayEscape(true, a.box, closeA);
        useOverlayEscape(showB, b.box, closeB);
      },
      { initialProps: { showB: true } },
    );

    // Fresh Escape closes the newest layer, B, and nothing reaches the page under it.
    const fresh = pressEscape(document.body, false);
    expect(closeB).toHaveBeenCalledTimes(1);
    expect(closeA).not.toHaveBeenCalled();
    expect(fresh.defaultPrevented).toBe(true);

    rerender({ showB: false });

    // A keydown spy after the first press: the repeat must not reach the page either.
    const spy = vi.fn();
    document.addEventListener("keydown", spy);
    try {
      const repeat = pressEscape(document.body, true);
      // The repeat still stops the key, but must not act on the list again: A stays open.
      expect(repeat.defaultPrevented).toBe(true);
      expect(spy).not.toHaveBeenCalled();
      expect(closeA).not.toHaveBeenCalled();

      // A fresh Escape now closes A, the layer that remains open.
      const next = pressEscape(document.body, false);
      expect(closeA).toHaveBeenCalledTimes(1);
      expect(next.defaultPrevented).toBe(true);
    } finally {
      document.removeEventListener("keydown", spy);
    }
  });
});
