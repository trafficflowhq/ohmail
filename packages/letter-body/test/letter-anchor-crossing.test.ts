/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { holdLetterFocusWatch, selectWholeLetter } from "../src/letter-focus";

/**
 * With C selected in ABCDE, two Shift+Left presses select B backwards: the first collapses the
 * range at the caret, the second extends from there. jsdom has no Selection.modify, so the move
 * is stubbed; the frame, the watch and the selection are real.
 */

let release: (() => void) | null = null;
let frame: HTMLIFrameElement | null = null;

function stubModify(selection: Selection): void {
  Object.defineProperty(selection, "modify", {
    configurable: true,
    value: (unit: string, direction: string, granularity: string) => {
      const node = selection.focusNode as Text | null;
      if (!node) return;
      const step = direction === "left" || direction === "backward" ? -1 : 1;
      selection.collapse(node, Math.max(0, Math.min(node.length, selection.focusOffset + step)));
    },
  });
}

function press(key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, shiftKey: true, bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event;
}

function letter(): { selection: Selection; text: Text } {
  frame = document.createElement("iframe");
  frame.className = "mb-frame";
  document.body.append(frame);
  const inner = frame.contentDocument!;
  inner.body.textContent = "ABCDE";
  release = holdLetterFocusWatch(window);
  selectWholeLetter(frame);
  const selection = inner.getSelection()!;
  stubModify(selection);
  return { selection, text: inner.body.firstChild as Text };
}

afterEach(() => {
  release?.();
  release = null;
  frame?.remove();
  frame = null;
});

describe("selecting past the starting point in a formatted letter", () => {
  it("two Shift+Left presses walk the selection back over the letters", () => {
    const { selection, text } = letter();
    selection.setBaseAndExtent(text, 2, text, 3);
    const first = press("ArrowLeft");
    expect(first.defaultPrevented, "the first press was left to the page").toBe(true);
    expect([selection.anchorOffset, selection.focusOffset]).toEqual([2, 2]);
    const second = press("ArrowLeft");
    expect(second.defaultPrevented, "the second press was left to the page").toBe(true);
    expect([selection.anchorOffset, selection.focusOffset]).toEqual([2, 1]);
    expect(selection.toString()).toBe("B");
  });

  it("a press in the app drops the memory: the next arrow stays with the page", () => {
    const { selection, text } = letter();
    selection.setBaseAndExtent(text, 2, text, 3);
    expect(press("ArrowLeft").defaultPrevented, "the first press was left to the page").toBe(true);
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    const after = press("ArrowLeft");
    expect(after.defaultPrevented).toBe(false);
    expect(selection.isCollapsed).toBe(true);
    expect(selection.toString()).toBe("");
  });

  it("turns back at the letter's edge without losing the starting point", () => {
    const { selection, text } = letter();
    selection.setBaseAndExtent(text, 0, text, 1);
    press("ArrowLeft");
    expect(press("ArrowLeft").defaultPrevented, "the press at the edge was left to the page").toBe(true);
    expect(selection.isCollapsed).toBe(true);
    expect(press("ArrowRight").defaultPrevented, "the press back was left to the page").toBe(true);
    expect(selection.toString()).toBe("A");
  });
});