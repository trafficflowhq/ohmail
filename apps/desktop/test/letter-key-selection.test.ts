/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { letterUnder } from "../src/engine-menu.js";

/*
 * The menu key over selected letter text: no point, so the frame comes from the document's focus. Hover is the
 * pointer's and has moved on, so it must not take the target from what the person selected.
 */
const HTML = '<p>Orchard rows</p><p><a href="https://garden.test/plan">the garden plan</a></p>';

function letterFrame() {
  const frame = document.createElement("iframe");
  frame.className = "mb-frame";
  document.body.appendChild(frame);
  const inner = frame.contentDocument!;
  inner.body.innerHTML = HTML;
  frame.getBoundingClientRect = () =>
    ({ left: 100, top: 50, right: 700, bottom: 450, width: 600, height: 400, x: 100, y: 50, toJSON: () => {} }) as DOMRect;
  Object.defineProperty(document, "activeElement", { value: frame, configurable: true });
  return { frame, inner };
}

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "activeElement");
  for (const frame of document.querySelectorAll("iframe.mb-frame")) frame.remove();
});

describe("letterUnder with the menu key over selected letter text", () => {
  it("keeps the copy for selected letter text: a moved-on hover is no target", () => {
    const { frame, inner } = letterFrame();
    const range = inner.createRange();
    range.selectNodeContents(inner.querySelector("p")!);
    const selection = inner.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    Object.defineProperty(inner, "activeElement", { value: inner.body, configurable: true });
    const links = inner.querySelectorAll("a");
    const anchor = links[0];
    vi.spyOn(inner, "querySelectorAll").mockImplementation((selector: string) =>
      selector === ":hover" ? ([anchor] as unknown as NodeListOf<Element>) : links,
    );
    const found = letterUnder(document, null);
    expect(found?.frame).toBe(frame);
    expect(found?.target, "selected text is not the hovered anchor").toBeNull();
    expect(found?.point).toEqual({ x: 100, y: 50 });
  });

  it("still targets a focused anchor", () => {
    const { frame, inner } = letterFrame();
    const anchor = inner.querySelector("a")!;
    const links = inner.querySelectorAll("a");
    vi.spyOn(inner, "querySelectorAll").mockImplementation((selector: string) =>
      selector === ":hover" ? ([anchor] as unknown as NodeListOf<Element>) : links,
    );
    anchor.focus();
    const found = letterUnder(document, null);
    expect(found?.frame).toBe(frame);
    expect(found?.target).toBe(anchor);
  });
});