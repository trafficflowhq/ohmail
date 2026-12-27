/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { letterUnder } from "../src/engine-menu.js";

/*
 * The menu key (no point) with a page button focused and a hover resting on a letter link: the focus picks the
 * letter, so the hovered link must not offer a menu. Give the letter the focus instead and its inner anchor is the
 * target.
 */
const HTML = '<a href="#a">orchard</a>';

function fixture() {
  const button = document.createElement("button");
  button.textContent = "Orchard";
  document.body.appendChild(button);
  const frame = document.createElement("iframe");
  frame.className = "mb-frame";
  document.body.appendChild(frame);
  const inner = frame.contentDocument!;
  inner.body.innerHTML = HTML;
  frame.getBoundingClientRect = () =>
    ({ left: 100, top: 50, right: 700, bottom: 450, width: 600, height: 400, x: 100, y: 50, toJSON: () => {} }) as DOMRect;
  Object.defineProperty(document, "activeElement", { value: button, configurable: true });
  return { button, frame, inner };
}

function stubHover(doc: Document, hovered: Element): void {
  const all = doc.querySelectorAll("*");
  vi.spyOn(doc, "querySelectorAll").mockImplementation((selector: string) =>
    selector === ":hover" ? ([hovered] as unknown as NodeListOf<Element>) : all,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "activeElement");
  for (const frame of document.querySelectorAll("iframe.mb-frame")) frame.remove();
  for (const button of document.querySelectorAll("button")) button.remove();
});

describe("letterUnder with the menu key and an unrelated hover", () => {
  it("offers nothing when the focus is a page button, not the hovered letter", () => {
    const { frame, inner } = fixture();
    stubHover(document, frame);
    stubHover(inner, inner.querySelector("a")!);
    expect(letterUnder(document, null)).toBeNull();
  });

  it("targets the inner anchor when the frame holds the focus", () => {
    const { frame, inner } = fixture();
    const anchor = inner.querySelector("a")!;
    stubHover(document, frame);
    stubHover(inner, anchor);
    Object.defineProperty(document, "activeElement", { value: frame, configurable: true });
    anchor.focus();
    const found = letterUnder(document, null);
    expect(found?.frame).toBe(frame);
    expect(found?.target).toBe(anchor);
  });
});