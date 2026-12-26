/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { holdLetterFocusWatch, selectWholeLetter } from "../src/letter-focus";

/**
 * A character list of an input method reports its keys with isComposing set or keyCode 229: such a
 * Tab must not hand the focus into the letter, and such a Ctrl+C must not run copy. The frame, the
 * watch and the anchor are real; frame.focus and execCommand are spies, the outer focus stays on body.
 */

let release: (() => void) | null = null;
let frame: HTMLIFrameElement | null = null;

function letter(): { focus: ReturnType<typeof vi.fn> } {
  frame = document.createElement("iframe");
  frame.className = "mb-frame";
  document.body.append(frame);
  const inner = frame.contentDocument!;
  const link = inner.createElement("a");
  link.href = "#place";
  link.textContent = "a place in the letter";
  inner.body.append(link);
  const focus = vi.fn();
  frame.focus = focus;
  release = holdLetterFocusWatch(window);
  selectWholeLetter(frame);
  return { focus };
}

/** A keydown on the window as a composing character list reports it: the flag or the legacy code. */
function composingKey(key: string, init: KeyboardEventInit & { ime?: boolean }): KeyboardEvent {
  const { ime, ...rest } = init;
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...rest });
  Object.defineProperty(event, "keyCode", { value: ime ? 229 : 0 });
  window.dispatchEvent(event);
  return event;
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

describe("keys of a character candidate list over a framed letter", () => {
  it("keeps Tab out of the letter while a character is being composed", () => {
    const { focus } = letter();
    composingKey("Tab", { isComposing: true, ime: false });
    expect(focus, "the composing Tab handed the focus into the letter").not.toHaveBeenCalled();
    composingKey("Tab", { isComposing: false, ime: true });
    expect(focus, "the legacy composing code handed the focus into the letter").not.toHaveBeenCalled();
    press("Tab", {});
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus.mock.calls[0]).toEqual([{ preventScroll: true }]);
  });

  it("runs no copy for a composing Ctrl+C and does copy for a plain one", () => {
    letter();
    const original = document.execCommand;
    const exec = vi.fn(() => true);
    document.execCommand = exec;
    try {
      const composing = composingKey("c", { isComposing: true, ctrlKey: true });
      expect(exec, "the composing Ctrl+C ran copy").not.toHaveBeenCalled();
      expect(composing.defaultPrevented).toBe(false);
      const plain = press("c", { ctrlKey: true });
      expect(exec).toHaveBeenCalledTimes(1);
      expect(exec).toHaveBeenCalledWith("copy");
      expect(plain.defaultPrevented).toBe(true);
    } finally {
      document.execCommand = original;
    }
  });
});