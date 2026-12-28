/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { holdLetterFocusWatch, selectWholeLetter } from "../src/letter-focus";

/**
 * A page press with a pen or a touch arrives as pointerdown alone, without a following mousedown.
 * It must end the letter last pressed just like a mouse press does, so Ctrl+C after it does not
 * copy the stale letter. The frame and the watch are real; execCommand is a stub, never a real
 * clipboard.
 */

let release: (() => void) | null = null;
let frame: HTMLIFrameElement | null = null;

function letter(): HTMLIFrameElement {
  frame = document.createElement("iframe");
  frame.className = "mb-frame";
  document.body.append(frame);
  frame.contentDocument!.body.textContent = "orchard";
  release = holdLetterFocusWatch(window);
  selectWholeLetter(frame);
  return frame;
}

function press(key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true });
  window.dispatchEvent(event);
  return event;
}

afterEach(() => {
  release?.();
  release = null;
  frame?.remove();
  frame = null;
});

describe("Copy after a page press with a pen or a touch", () => {
  it("drops the letter last pressed on a bare pointerdown, so copy runs no more", () => {
    letter();
    const original = document.execCommand;
    const exec = vi.fn(() => true);
    document.execCommand = exec;
    try {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
      const copy = press("c");
      expect(exec, "a pointer-only page press still let the stale letter take Copy").not.toHaveBeenCalled();
      expect(copy.defaultPrevented, "the stale copy was prevented").toBe(false);
    } finally {
      document.execCommand = original;
    }
  });

  it("still copies the letter when no outer press intervenes", () => {
    letter();
    const original = document.execCommand;
    const exec = vi.fn(() => true);
    document.execCommand = exec;
    try {
      const copy = press("c");
      expect(exec, "Ctrl+C ran no copy").toHaveBeenCalledTimes(1);
      expect(exec).toHaveBeenCalledWith("copy");
      expect(copy.defaultPrevented, "the copy was not prevented").toBe(true);
    } finally {
      document.execCommand = original;
    }
  });
});