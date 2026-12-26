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

/** Escape on `target`, bubbles and cancelable, with the given key code and composing mark. */
function pressEscape(target: EventTarget, keyCode: number, composing: boolean): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
    isComposing: composing,
  });
  // The constructor carries no key code; give the event the one an input method reports.
  Object.defineProperty(event, "keyCode", { value: keyCode });
  target.dispatchEvent(event);
  return event;
}

describe("useOverlayEscape with the input method's key", () => {
  afterEach(() => {
    cleanup();
    for (const div of document.body.querySelectorAll("div")) div.remove();
  });

  it("leaves a key code 229 Escape to the input method, then closes on a plain Escape", () => {
    const onClose = vi.fn();
    const { box, div } = mountBox();
    renderHook(() => useOverlayEscape(true, box, onClose));

    // Key code 229 ends a text composition: the composition owns it, not the layer.
    const processKey = pressEscape(document.body, 229, false);
    expect(onClose).not.toHaveBeenCalled();
    expect(processKey.defaultPrevented).toBe(false);

    const plain = pressEscape(document.body, 27, false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(plain.defaultPrevented).toBe(true);
  });
});
