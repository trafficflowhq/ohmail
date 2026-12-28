/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { holdLetterFocusWatch, selectWholeLetter } from "../src/letter-focus";

/**
 * A key someone else already claimed (a capture listener that cancelled it) is not the letter's:
 * the framed reader must leave Copy and Select all to whoever took the key. The frame and the
 * watch are real; execCommand is a stub, never a real clipboard.
 */

function claimKey(e: KeyboardEvent): void {
  e.preventDefault();
}

function claimedLetter(): { el: HTMLIFrameElement; release: () => void } {
  const el = document.createElement("iframe");
  el.className = "mb-frame";
  document.body.append(el);
  el.contentDocument!.body.textContent = "orchard";
  window.addEventListener("keydown", claimKey, true);
  const release = holdLetterFocusWatch(window);
  selectWholeLetter(el);
  return { el, release };
}

function press(key: string, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
}

describe("A key another control already claimed, over a framed letter", () => {
  it("leaves the taken Copy and Select all to whoever took them", () => {
    const { el, release } = claimedLetter();
    const original = document.execCommand;
    const exec = vi.fn(() => true);
    document.execCommand = exec;
    try {
      press("c", { ctrlKey: true });
      expect(exec, "a claimed Copy still ran from the letter").not.toHaveBeenCalled();
      el.contentDocument!.getSelection()?.removeAllRanges();
      press("a", { ctrlKey: true });
      expect(el.contentDocument!.getSelection()?.isCollapsed, "a claimed Select all selected the letter").toBe(true);
    } finally {
      window.removeEventListener("keydown", claimKey, true);
      document.execCommand = original;
      release();
      el.remove();
    }
  });

  it("takes Copy and Select all again once nothing claims the keys", () => {
    const { el, release } = claimedLetter();
    window.removeEventListener("keydown", claimKey, true);
    const original = document.execCommand;
    const exec = vi.fn(() => true);
    document.execCommand = exec;
    try {
      const all = press("a", { ctrlKey: true });
      expect(el.contentDocument!.getSelection()?.toString()).toContain("orchard");
      expect(all.defaultPrevented, "the freed Select all was not taken").toBe(true);
      const copy = press("c", { ctrlKey: true });
      expect(exec, "the freed Copy ran no copy").toHaveBeenCalledTimes(1);
      expect(exec).toHaveBeenCalledWith("copy");
      expect(copy.defaultPrevented, "the freed Copy was not prevented").toBe(true);
    } finally {
      document.execCommand = original;
      release();
      el.remove();
    }
  });
});