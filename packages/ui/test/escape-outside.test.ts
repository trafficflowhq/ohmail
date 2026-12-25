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

/** Escape on `target`, bubbles and cancelable; the composed mark says a text composition was under way. */
function pressEscape(target: EventTarget, composing: boolean): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
    isComposing: composing,
  });
  target.dispatchEvent(event);
  return event;
}

describe("useOverlayEscape", () => {
  afterEach(() => {
    cleanup();
    for (const div of document.body.querySelectorAll("div")) div.remove();
  });

  it("lets a composing Escape end the composition instead of closing the layer", () => {
    const onClose = vi.fn();
    const { box, div } = mountBox();
    renderHook(() => useOverlayEscape(true, box, onClose));

    const composing = pressEscape(document.body, true);
    expect(onClose).not.toHaveBeenCalled();
    expect(composing.defaultPrevented).toBe(false);

    const plain = pressEscape(document.body, false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(plain.defaultPrevented).toBe(true);
  });

  it("keeps a plain Escape inside the box for its own handler, and stops after unmount", () => {
    const onClose = vi.fn();
    const { box, div } = mountBox();
    const seen: KeyboardEvent[] = [];
    const hear = (event: Event): void => {
      seen.push(event as KeyboardEvent);
    };
    div.addEventListener("keydown", hear);
    const view = renderHook(() => useOverlayEscape(true, box, onClose));

    const inside = pressEscape(div, false);
    expect(seen).toHaveLength(1);
    expect(inside.defaultPrevented).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    view.unmount();
    div.removeEventListener("keydown", hear);
    const after = pressEscape(document.body, false);
    expect(after.defaultPrevented).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });
});
