/** @vitest-environment jsdom */
/**
 * INDENTATION THAT SURVIVES A DRAFT: a line the author indented with two typed spaces is saved with
 * them and reopened with them — the way it looked before reload — including when the line was a
 * code block while it was being written and the block was turned off again.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import type { EditorHandle } from "../../src/write/ports.js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { Editor as TiptapEditor } from "@tiptap/react";
import type { RichValue } from "@ohmail/app-logic/writing/rich-text";
import { richEditor } from "../../src/write/editor/index.js";
import { applyCodeBlock } from "../../src/write/editor/commands.js";

const LABEL = "Letter text";

beforeAll(() => {
  const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  for (const proto of [Range.prototype, Element.prototype] as {
    getClientRects?: unknown;
    getBoundingClientRect?: unknown;
  }[]) {
    if (typeof proto.getClientRects !== "function") proto.getClientRects = empty;
    if (typeof proto.getBoundingClientRect !== "function")
      proto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

const Editor = richEditor({
  href: (raw) => raw,
  useRendered: () => undefined,
});

function mount(initial: RichValue) {
  let replaceValue!: (value: RichValue) => void;
  let handle: EditorHandle | null = null;
  const said: RichValue[] = [];
  function Screen() {
    const [value, setValue] = useState(initial);
    replaceValue = setValue;
    return (
      <Editor
        value={value}
        onChange={(next) => {
          said.push(next);
          setValue(next);
        }}
        label={LABEL}
        placeholder="Write something"
        editable
        focusAtMount={false}
        onHandle={(next) => {
          handle = next;
        }}
      />
    );
  }
  render(<Screen />);
  const surface = screen.getByRole("textbox", { name: LABEL }) as HTMLElement;
  return {
    said,
    replaceValue,
    handle: () => handle!,
    editor: () => (surface as HTMLElement & { editor: TiptapEditor }).editor,
  };
}

describe("reopening a draft", () => {
  it("keeps the two leading spaces the author typed, after a code block was turned off", () => {
    const m = mount({ text: "", html: "" });
    act(() => {
      m.editor()
        .chain()
        .focus()
        .insertContent([
          { type: "text", text: "Body prose" },
          { type: "hardBreak" },
          { type: "text", text: "separate line" },
        ])
        .run();
    });
    // The caret sits on the last line; Code block takes that line.
    act(() => applyCodeBlock(m.editor()));
    // Enter inside the block, then the indented line.
    act(() => {
      m.editor()
        .chain()
        .focus()
        .insertContent([{ type: "text", text: "\n  keep two spaces" }])
        .run();
    });
    // Code block again: back to ordinary paragraphs, the indent still on screen.
    act(() => applyCodeBlock(m.editor()));

    const saved = m.said.at(-1)!;
    // The save itself keeps the spaces — the fault is the read-back.
    expect(saved.html).toContain("  keep two spaces");

    cleanup();
    const reopened = mount(saved);
    expect(reopened.editor().getHTML()).toContain("  keep two spaces");
    expect(reopened.editor().getText()).toContain("  keep two spaces");
  });

  it("keeps indentation when a saved draft arrives after the editor opens", () => {
    const draft = mount({ text: "", html: "" });
    act(() => draft.replaceValue({ text: "  indented", html: "<p>  indented</p>" }));
    expect(draft.editor().getText()).toBe("  indented");
    expect(draft.said).toEqual([]);
  });

  it("keeps indentation when the compose handle replaces the text", () => {
    const draft = mount({ text: "", html: "" });
    act(() => draft.handle().insert({ text: "  indented", html: "<p>  indented</p>" }, "replace"));
    expect(draft.editor().getText()).toBe("  indented");
  });
});
