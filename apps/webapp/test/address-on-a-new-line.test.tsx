/** @vitest-environment jsdom */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { within } from "@testing-library/react";
import { richEditor } from "@ohmail/app/write/editor";
import { linkHref, useRenderedLinks } from "@ohmail/letter-body/links";
import { EMPTY_RICH, type RichValue } from "@ohmail/app-logic/writing/rich-text";
import { TextProvider } from "../../../packages/app/src/text/index.js";
import messages from "../messages/en.json";
import { key, load, typeText } from "./fixtures/rich-editor-boundaries-driver";
import { editorOf } from "./fixtures/rich-editor-driver";

/*
 * THE ADDRESS ON A NEW LINE. The word a typed space finds before it ends at a line break as it
 * ends at a space: an address on its own line links to itself, never to the word above.
 */

const RichEditor = richEditor({ href: linkHref, useRendered: useRenderedLinks });
const noHandle = () => {};

beforeAll(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  const emptyList = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  const zeroRect = () => new DOMRect(0, 0, 0, 0);
  for (const proto of [Range.prototype, Element.prototype] as Array<{ getClientRects?: unknown; getBoundingClientRect?: unknown }>) {
    if (typeof proto.getClientRects !== "function") proto.getClientRects = emptyList;
    if (typeof proto.getBoundingClientRect !== "function") proto.getBoundingClientRect = zeroRect;
  }
});

let host: HTMLElement | null = null;
let root: Root | null = null;

function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  function Harness() {
    const [value, setValue] = React.useState<RichValue>(EMPTY_RICH);
    return (
      <RichEditor value={value} onChange={setValue} label={messages.write.text}
        placeholder={messages.write.placeholder} editable focusAtMount={false} onHandle={noHandle} />
    );
  }
  root = createRoot(host);
  act(() => {
    root!.render(<TextProvider locale="en" messages={messages} timeZone="UTC"><Harness /></TextProvider>);
  });
  const editor = editorOf(within(host!).getByRole("textbox", { name: messages.write.text }));
  return { editor: () => editor, html: () => editor.getHTML() };
}

afterEach(() => {
  act(() => { root?.unmount(); });
  root = null;
  host?.remove();
  host = null;
});

const linked = (href: string, text: string) =>
  `<a target="_blank" rel="noopener noreferrer nofollow" href="${href}">${text}</a>`;

describe("an address on its own line links to itself", () => {
  it("an address after a line break is not glued to the word above", () => {
    const ed = mount();
    load(ed, "<p></p>", 1);
    typeText(ed, "mail");
    key(ed, "Enter");
    typeText(ed, "someone@example.com. ");
    expect(ed.html()).toBe(`<p>mail<br>${linked("mailto:someone@example.com", "someone@example.com")}. </p>`);
  });

  it("a web address after a line break links to itself", () => {
    const ed = mount();
    load(ed, "<p></p>", 1);
    typeText(ed, "intro");
    key(ed, "Enter");
    typeText(ed, "https://example.com. ");
    expect(ed.html()).toBe(`<p>intro<br>${linked("https://example.com", "https://example.com")}. </p>`);
  });

  it("a plain word before the address after a line break stays plain", () => {
    const ed = mount();
    load(ed, "<p></p>", 1);
    typeText(ed, "intro");
    key(ed, "Enter");
    typeText(ed, "foo https://example.com. ");
    expect(ed.html()).toBe(`<p>intro<br>foo ${linked("https://example.com", "https://example.com")}. </p>`);
  });

  it("without a line break, an address mid-line links as before", () => {
    const ed = mount();
    load(ed, "<p></p>", 1);
    typeText(ed, "write to someone@example.com. ");
    expect(ed.html()).toBe(`<p>write to ${linked("mailto:someone@example.com", "someone@example.com")}. </p>`);
  });
});