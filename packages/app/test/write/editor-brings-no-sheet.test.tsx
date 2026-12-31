/** @vitest-environment jsdom */
/**
 * OPENING AN EDITOR PUTS NO STYLE SHEET INTO THE PAGE. Tiptap would add one at each opening and take it out at the
 * closing, and WebKit then works out the style of every letter in the conversation anew, twice for one Reply. The
 * rules stand in `prosemirror.css` instead; the second case names what the library brings, so an update that changes
 * its sheet is seen here and carried over.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { Editor } from "@tiptap/react";
import { afterEach, expect, it } from "vitest";
import { EXTENSIONS } from "../../src/write/editor/schema.js";
import { RichEditor } from "../../src/write/editor/RichEditor.js";

afterEach(cleanup);

const sheets = () => document.querySelectorAll("style, link[rel=stylesheet]").length;

it("opens and closes an editor with the page's sheets untouched", async () => {
  const before = sheets();
  const view = render(
    <RichEditor
      value={{ text: "", html: "" }}
      onChange={() => undefined}
      placeholder="Reply"
      label="Reply body"
      editable
      links={{ href: (raw) => raw, useRendered: () => undefined }}
      onHandle={() => undefined}
    />,
  );
  await screen.findByRole("textbox", { name: "Reply body" });
  expect(sheets(), "while it is open").toBe(before);
  view.unmount();
  expect(sheets(), "after it is closed").toBe(before);
});

it("knows every rule of the library's own sheet", () => {
  const editor = new Editor({ extensions: EXTENSIONS, injectCSS: true });
  const text = editor
    .css!.textContent!.replace(/\/\*.*?\*\//gs, "")
    .replace(/\s+/g, " ")
    .trim();
  editor.destroy();
  expect(text.split(/(?<=\}) (?=[.@i])/)).toMatchInlineSnapshot(`
    [
      ".ProseMirror { position: relative; }",
      ".ProseMirror { word-wrap: break-word; white-space: pre-wrap; white-space: break-spaces; -webkit-font-variant-ligatures: none; font-variant-ligatures: none; font-feature-settings: "liga" 0; }",
      ".ProseMirror [contenteditable="false"] { white-space: normal; }",
      ".ProseMirror [contenteditable="false"] [contenteditable="true"] { white-space: pre-wrap; }",
      ".ProseMirror pre { white-space: pre-wrap; }",
      "img.ProseMirror-separator { display: inline !important; border: none !important; margin: 0 !important; width: 0 !important; height: 0 !important; }",
      ".ProseMirror-gapcursor { display: none; pointer-events: none; position: absolute; margin: 0; }",
      ".ProseMirror-gapcursor:after { content: ""; display: block; position: absolute; top: -2px; width: 20px; border-top: 1px solid black; animation: ProseMirror-cursor-blink 1.1s steps(2, start) infinite; }",
      "@keyframes ProseMirror-cursor-blink { to { visibility: hidden; } }",
      ".ProseMirror-hideselection *::selection { background: transparent; }",
      ".ProseMirror-hideselection *::-moz-selection { background: transparent; }",
      ".ProseMirror-hideselection * { caret-color: transparent; }",
      ".ProseMirror-focused .ProseMirror-gapcursor { display: block; }",
    ]
  `);
});
