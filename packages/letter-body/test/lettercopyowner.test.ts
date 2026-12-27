/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdLetterFocusWatch, selectWholeLetter } from "../src/letter-focus";

/**
 * The menu's Select all replaces a selection left in the page: afterwards mod+c must copy the
 * letter, and the keys must do the same for mod+a. A selection made after it is the page's own
 * again and copy stays out of it.
 */

let release: (() => void) | null = null;
let frame: HTMLIFrameElement | null = null;
let paragraph: HTMLElement | null = null;
let exec: ReturnType<typeof vi.fn>;
let originalExec: typeof document.execCommand;

function letter(): { outer: Selection; paragraph: HTMLElement } {
  frame = document.createElement("iframe");
  frame.className = "mb-frame";
  document.body.append(frame);
  frame.contentDocument!.body.textContent = "LETTER";
  paragraph = document.createElement("p");
  paragraph.textContent = "OLD";
  document.body.append(paragraph);
  release = holdLetterFocusWatch(window);
  return { outer: document.getSelection()!, paragraph };
}

function press(key: string, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  originalExec = document.execCommand;
  exec = vi.fn(() => true);
  document.execCommand = exec;
});

afterEach(() => {
  document.execCommand = originalExec;
  release?.();
  release = null;
  frame?.remove();
  frame = null;
  paragraph?.remove();
  paragraph = null;
  document.getSelection()?.removeAllRanges();
});

describe("Select all over a letter with an old page selection", () => {
  it("hands copy to the letter after the menu's Select all", () => {
    const { outer, paragraph: page } = letter();
    outer.selectAllChildren(page);
    selectWholeLetter(frame!);
    expect(outer.isCollapsed, "the old page selection survived Select all").toBe(true);
    expect(frame!.contentDocument!.getSelection()!.toString()).toBe("LETTER");
    const event = press("c", { ctrlKey: true });
    expect(event.defaultPrevented, "mod+c after Select all was not handled").toBe(true);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledWith("copy");
  });

  it("hands copy to the letter after the select-all key", () => {
    const { outer, paragraph: page } = letter();
    selectWholeLetter(frame!);
    frame!.contentDocument!.getSelection()!.removeAllRanges();
    outer.selectAllChildren(page);
    const all = press("a", { ctrlKey: true });
    expect(all.defaultPrevented, "the select-all key was not handled").toBe(true);
    expect(outer.isCollapsed, "the old page selection survived the select-all key").toBe(true);
    const event = press("c", { ctrlKey: true });
    expect(event.defaultPrevented, "mod+c after the select-all key was not handled").toBe(true);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledWith("copy");
  });

  it("leaves a selection made after Select all to the page", () => {
    const { outer, paragraph: page } = letter();
    selectWholeLetter(frame!);
    outer.selectAllChildren(page);
    const event = press("c", { ctrlKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(exec).not.toHaveBeenCalled();
  });
});