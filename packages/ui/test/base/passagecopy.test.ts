/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { noteContextPress, ownSelectionOnPress } from "../../src/base/index.js";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function paragraphs(...words: string[]): HTMLParagraphElement[] {
  return words.map((word) => {
    const p = document.createElement("p");
    p.textContent = word;
    document.body.append(p);
    return p;
  });
}

describe("selected text under a context press", () => {
  it("keeps the app's menu for either of two selected passages", () => {
    const [first, second] = paragraphs("first passage", "second passage");
    const ranges = [first, second].map((p) => {
      const range = document.createRange();
      range.selectNodeContents(p.firstChild!);
      return range;
    });
    const removeAllRanges = vi.fn();
    vi.spyOn(document, "getSelection").mockReturnValue({
      rangeCount: 2,
      isCollapsed: false,
      getRangeAt: (i: number) => ranges[i],
      anchorNode: second.firstChild,
      focusNode: second.firstChild,
      removeAllRanges,
    } as unknown as Selection);
    for (const surface of [second, first]) {
      noteContextPress({ currentTarget: surface, button: 2, ctrlKey: false });
      expect(ownSelectionOnPress({ target: surface, currentTarget: surface })).toBe(true);
    }
    expect(removeAllRanges).not.toHaveBeenCalled();
  });

  it("clears a word the browser picked after a collapsed press", () => {
    const [surface] = paragraphs("selected word here");
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.collapse(surface.firstChild!, 0);
    noteContextPress({ currentTarget: surface, button: 2, ctrlKey: false });
    expect(selection.isCollapsed).toBe(true);
    // What WebKit on macOS does between the press and the context menu event.
    selection.setBaseAndExtent(surface.firstChild!, 0, surface.firstChild!, 3);
    expect(ownSelectionOnPress({ target: surface, currentTarget: surface })).toBe(false);
    expect(selection.isCollapsed).toBe(true);
    selection.removeAllRanges();
  });
});
