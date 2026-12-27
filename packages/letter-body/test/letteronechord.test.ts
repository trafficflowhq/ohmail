/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { holdLetterFocusWatch, selectWholeLetter } from "../src/letter-focus";

/**
 * Both modifiers held at once is a chord from elsewhere: Copy and Select all count only a single
 * modifier. The frame and the watch are real; execCommand is a stub, never a real clipboard.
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

function press(key: string, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
}

afterEach(() => {
  release?.();
  release = null;
  frame?.remove();
  frame = null;
});

describe("Copy and Select all with both modifiers held over a framed letter", () => {
  it("ignores copy and select-all carrying both modifiers at once", () => {
    const el = letter();
    const original = document.execCommand;
    const exec = vi.fn(() => true);
    document.execCommand = exec;
    try {
      const copy = press("c", { ctrlKey: true, metaKey: true });
      expect(exec, "both modifiers together ran copy").not.toHaveBeenCalled();
      expect(copy.defaultPrevented, "the both-modifiers copy was prevented").toBe(false);
      el.contentDocument!.getSelection()?.removeAllRanges();
      const all = press("a", { ctrlKey: true, metaKey: true });
      expect(el.contentDocument!.getSelection()?.isCollapsed, "the both-modifiers select-all selected the letter").toBe(true);
      expect(all.defaultPrevented, "the both-modifiers select-all was prevented").toBe(false);
    } finally {
      document.execCommand = original;
    }
  });

  it("still runs select-all and copy for a single modifier", () => {
    const el = letter();
    const original = document.execCommand;
    const exec = vi.fn(() => true);
    document.execCommand = exec;
    try {
      const all = press("a", { metaKey: true });
      expect(all.defaultPrevented, "Meta+A alone was not taken").toBe(true);
      expect(el.contentDocument!.getSelection()?.toString()).toContain("orchard");
      const copy = press("c", { ctrlKey: true });
      expect(exec, "Ctrl+C alone ran no copy").toHaveBeenCalledTimes(1);
      expect(exec).toHaveBeenCalledWith("copy");
      expect(copy.defaultPrevented, "the single-modifier copy was not prevented").toBe(true);
    } finally {
      document.execCommand = original;
      release?.();
      release = null;
      frame?.remove();
      frame = null;
    }
  });
});