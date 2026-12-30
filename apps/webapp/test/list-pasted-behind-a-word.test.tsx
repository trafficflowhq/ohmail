/** @vitest-environment jsdom */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { act } from "react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { mountWriteEditor, type MountedEditor } from "./_write-1-editor";
import { EMPTY_RICH, type RichValue } from "@ohmail/app-logic/writing/rich-text";
import { pasteInto } from "./fixtures/rich-editor-driver";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * A list pasted behind a word starts on its own line: "here:" keeps its words, the list stands
 * whole below, and words that stood behind the caret stand below the list, on their own line.
 */

/** jsdom has no layout, and the editor's focus scrolls the selection into view; see the rich-editor suite. */
beforeAll(() => {
  const emptyList = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  const zeroRect = () => new DOMRect(0, 0, 0, 0);
  for (const proto of [Range.prototype, Element.prototype] as Array<{ getClientRects?: unknown; getBoundingClientRect?: unknown }>) {
    if (typeof proto.getClientRects !== "function") proto.getClientRects = emptyList;
    if (typeof proto.getBoundingClientRect !== "function") proto.getBoundingClientRect = zeroRect;
  }
});

let mounted: MountedEditor | null = null;

function mount(initial: RichValue = EMPTY_RICH): MountedEditor {
  mounted = mountWriteEditor(initial, "Reply");
  return mounted;
}

afterEach(() => {
  mounted?.unmount();
  mounted = null;
});

/** A block's text with a hard break read as `\n`. */
const linesOf = (node: ProseMirrorNode): string =>
  node.textBetween(0, node.content.size, "\n\n", (leaf) => (leaf.type.name === "hardBreak" ? "\n" : ""));

/** The document as its blocks: a paragraph as its lines, a list as its items, anything else by name. */
function blocksOf(ed: MountedEditor): Array<string | Record<string, string[]>> {
  const out: Array<string | Record<string, string[]>> = [];
  ed.editor().state.doc.forEach((node) => {
    if (node.type.name === "paragraph") out.push(linesOf(node));
    else if (node.type.name.endsWith("List")) {
      const items: string[] = [];
      node.forEach((item) => {
        items.push(linesOf(item));
      });
      out.push({ [node.type.name]: items });
    } else out.push(node.type.name);
  });
  return out;
}

function paste(ed: MountedEditor, clip: { text?: string; html?: string }): void {
  act(() => {
    pasteInto(ed.surface(), clip);
  });
}

const LIST_TEXT = "1. first\n2. second\ntake note";
const LIST_HTML = "<ol><li>first</li><li>second</li></ol><p>take note</p>";

describe("a list pasted behind a word starts on its own line", () => {
  it("the words before the caret stay in their line, and the list stands whole below them", () => {
    const ed = mount({ text: "", html: "<p>here:</p>" });
    act(() => {
      ed.editor().commands.setTextSelection(6);
    });
    paste(ed, { text: LIST_TEXT });
    expect(blocksOf(ed)).toEqual(["here:", { orderedList: ["first", "second"] }, "take note"]);
  });

  it("markup comes in the same way as plain text", () => {
    const ed = mount({ text: "", html: "<p>here:</p>" });
    act(() => {
      ed.editor().commands.setTextSelection(6);
    });
    paste(ed, { text: LIST_TEXT, html: LIST_HTML });
    expect(blocksOf(ed)).toEqual(["here:", { orderedList: ["first", "second"] }, "take note"]);
  });

  it("what stood behind the caret goes on under the list, on its own line", () => {
    const ed = mount({ text: "", html: "<p>here:after</p>" });
    act(() => {
      ed.editor().commands.setTextSelection(6);
    });
    paste(ed, { text: "1. first\n2. second" });
    expect(blocksOf(ed)).toEqual(["here:", { orderedList: ["first", "second"] }, "after"]);
  });

  it("in an empty line the list takes the line's place, and no empty line stands above it", () => {
    const ed = mount();
    paste(ed, { text: "1. first\n2. second" });
    expect(blocksOf(ed)[0]).toEqual({ orderedList: ["first", "second"] });
  });

  it("a caret inside a list stays as it is today: the list keeps its place, the paste beside it", () => {
    const ed = mount({ text: "", html: "<ul><li><p>item</p></li></ul>" });
    act(() => {
      ed.editor().commands.setTextSelection(7);
    });
    paste(ed, { text: "- a\n- b" });
    expect(blocksOf(ed)).toEqual([{ bulletList: ["itema", "b"] }, ""]);
  });

  /* Enter in a letter is a line break inside the paragraph, so the caret's line is a part of it. Under a list at the
     end of a letter the editor keeps an empty line, to go on writing. */
  const at = (html: string, caret: number): MountedEditor => {
    const ed = mount({ text: "", html });
    act(() => {
      ed.editor().commands.setTextSelection(caret);
    });
    return ed;
  };
  it.each([
    ["behind words on a second line", "<p>hello<br>here:</p>", 12, ["hello\nhere:", "LIST", ""]],
    ["on an empty line under words: no empty line is left above the list", "<p>here:<br></p>", 7, ["here:", "LIST", ""]],
    ["on the second of two empty lines: the first one stays", "<p>here:<br><br></p>", 8, ["here:\n", "LIST", ""]],
    ["at the end of a line with another under it", "<p>here:<br>after</p>", 6, ["here:", "LIST", "after"]],
    ["on an empty line between two", "<p>here:<br><br>after</p>", 7, ["here:", "LIST", "after"]],
    ["before words", "<p>after</p>", 1, ["LIST", "after"]],
    ["before the words of a second line", "<p>here:<br>after</p>", 7, ["here:", "LIST", "after"]],
  ] as const)("%s", (_where, html, caret, blocks) => {
    const ed = at(html, caret);
    paste(ed, { text: "1. first\n2. second" });
    const list = { orderedList: ["first", "second"] };
    expect(blocksOf(ed)).toEqual(blocks.map((b) => (b === "LIST" ? list : b)));
  });

  it("a last line of the paste joins the words behind the caret, and the caret stands between them", () => {
    const ed = at("<p>here:after</p>", 6);
    paste(ed, { text: LIST_TEXT });
    expect(blocksOf(ed)).toEqual(["here:", { orderedList: ["first", "second"] }, "take noteafter"]);
    act(() => {
      ed.editor().commands.insertContent("|");
    });
    expect(blocksOf(ed).at(-1)).toBe("take note|after");
  });

  it("the caret stands at the end of a pasted list", () => {
    const ed = at("<p>here:<br>after</p>", 6);
    paste(ed, { text: "- a\n- b" });
    act(() => {
      ed.editor().commands.insertContent("|");
    });
    expect(blocksOf(ed)).toEqual(["here:", { bulletList: ["a", "b|"] }, "after"]);
  });

  it("marked words give their place to the list", () => {
    const ed = mount({ text: "", html: "<p>here: old words after</p>" });
    act(() => {
      ed.editor().commands.setTextSelection({ from: 7, to: 16 });
    });
    paste(ed, { text: "- a\n- b" });
    expect(blocksOf(ed)).toEqual(["here: ", { bulletList: ["a", "b"] }, " after"]);
  });

  it("words copied out of one item join the line as words", () => {
    const ed = at("<p>here: </p>", 7);
    paste(ed, { text: "two words", html: '<ul data-pm-slice="3 3 []"><li><p>two words</p></li></ul>' });
    expect(blocksOf(ed)).toEqual(["here: two words"]);
  });

  it("one undo takes the whole paste back", () => {
    const ed = mount({ text: "", html: "<p>here: after</p>" });
    const start = ed.editor().state.doc;
    act(() => {
      ed.editor().commands.setTextSelection(6);
    });
    paste(ed, { text: LIST_TEXT });
    act(() => {
      ed.editor().commands.undo();
    });
    expect(ed.editor().state.doc.eq(start)).toBe(true);
  });
});