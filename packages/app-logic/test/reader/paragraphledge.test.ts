/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { readingLanding, useThreadPosition } from "../../src/reader/reading-place.js";

/**
 * A gap before the text inside a frame: the probe at the frame's top finds no caret, and must walk
 * down in small steps instead of jumping past the element under it, or it leaves the visible
 * interval and the first paragraph below the picture never becomes the landing.
 */

afterEach(cleanup);

const box = (top: number, width: number, height: number) =>
  ({ top, bottom: top + height, left: 0, right: width, width, height, x: 0, y: top }) as DOMRect;

function world() {
  const scroller = document.createElement("div");
  scroller.getBoundingClientRect = () => box(0, 800, 500);
  scroller.scrollTop = 200;
  Object.defineProperty(scroller, "scrollHeight", { value: 3000 });
  const article = document.createElement("article");
  const frame = document.createElement("iframe");
  frame.className = "mb-frame";
  frame.getBoundingClientRect = () => box(0, 500, 900);
  article.append(frame);
  scroller.append(article);
  document.body.append(scroller);
  const doc = frame.contentDocument!;
  doc.body.getBoundingClientRect = () => box(0, 500, 900);
  doc.elementFromPoint = () => doc.body;
  return { scroller, article, doc };
}

const letters = (article: HTMLElement) => new Map([["a", { letter: article, top: 150, bottom: 1200 }]]);

it("holds the first visible paragraph when the frame's top is an empty gap", () => {
  const { scroller, article, doc } = world();
  const text = doc.createTextNode("the first paragraph of the letter");
  doc.body.append(text);
  let textTop = 40;
  const range = doc.createRange();
  range.setStart(text, 0);
  range.collapse(true);
  range.getBoundingClientRect = () => box(textTop, 200, 18);
  const caret = vi.fn((x: number, y: number) => (y < 40 ? null : range));
  doc.caretRangeFromPoint = caret;

  const { result } = renderHook(() => useThreadPosition(scroller, true, () => undefined, { current: null }));
  const at = letters(article);
  const layout = { at, line: 14, view: 500, farEdge: 250 };
  result.current.layout.current = layout;

  result.current.rememberReadingAnchor();
  // The picture below loads and the paragraph moves down; the hold must follow it.
  textTop = 140;
  const landing = readingLanding(scroller, layout, result.current.readingAnchor.current!);
  expect(landing?.top! - landing?.offset!).toBe(300);

  document.body.innerHTML = "";
});

it("keeps the letter's own top and the probe limit when no caret is ever found", () => {
  const { scroller, article, doc } = world();
  const caret = vi.fn(() => null);
  doc.caretRangeFromPoint = caret;

  const { result } = renderHook(() => useThreadPosition(scroller, true, () => undefined, { current: null }));
  const at = letters(article);
  const layout = { at, line: 14, view: 500, farEdge: 250 };
  result.current.layout.current = layout;

  result.current.rememberReadingAnchor();
  expect(caret.mock.calls.length).toBeLessThanOrEqual(12);
  const landing = readingLanding(scroller, layout, result.current.readingAnchor.current!);
  expect(landing?.top! - landing?.offset!).toBe(200);

  document.body.innerHTML = "";
});
