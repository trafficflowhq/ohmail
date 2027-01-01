/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { readingLanding, useThreadPosition } from "../../src/reader/reading-place.js";

/**
 * A letter held while its frame has not loaded keeps an empty text anchor. The frame then arrives and
 * the caret measures a paragraph; the next measurement must take that range, or the landing stays on
 * the letter's own top while the text has already moved down under the pictures.
 */

afterEach(cleanup);

const box = (top: number, width: number, height: number) =>
  ({ top, bottom: top + height, left: 0, right: width, width, height, x: 0, y: top }) as DOMRect;

function heldLetter() {
  const scroller = document.createElement("div");
  scroller.getBoundingClientRect = () => box(0, 800, 500);
  scroller.scrollTop = 200;
  Object.defineProperty(scroller, "scrollHeight", { value: 3000 });
  const earlier = document.createElement("article");
  const article = document.createElement("article");
  scroller.append(earlier, article);
  document.body.append(scroller);
  const at = new Map([
    ["earlier", { letter: earlier, top: 0, bottom: 150 }],
    ["a", { letter: article, top: 150, bottom: 1200 }],
  ]);
  const { result } = renderHook(() => useThreadPosition(scroller, true, () => undefined, { current: null }));
  const layout = { at, line: 14, view: 500, farEdge: 250 };
  result.current.layout.current = layout;
  result.current.rememberReadingAnchor();
  const held = result.current.readingAnchor.current;
  // The frame of letter "a" loads only after the hold already took the letter with no text.
  const frame = document.createElement("iframe");
  frame.className = "mb-frame";
  frame.getBoundingClientRect = () => box(0, 500, 900);
  article.append(frame);
  const doc = frame.contentDocument!;
  doc.body.getBoundingClientRect = () => box(0, 500, 900);
  doc.elementFromPoint = () => doc.body;
  const text = doc.createTextNode("the paragraph below the pictures");
  doc.body.append(text);
  const range = doc.createRange();
  range.setStart(text, 0);
  range.collapse(true);
  let textTop = 14;
  range.getBoundingClientRect = () => box(textTop, 200, 18);
  doc.caretRangeFromPoint = () => range;
  return { scroller, result, layout, doc, held, moveText: (top: number) => (textTop = top) };
}

it("takes the range a late frame's paragraph measures", () => {
  const { scroller, result, layout, held, moveText } = heldLetter();
  expect(held?.text).toBe(null);
  result.current.rememberReadingAnchor("a", held);
  moveText(114);
  const landing = readingLanding(scroller, layout, result.current.readingAnchor.current!);
  expect(landing?.top! - landing?.offset!).toBe(300);
  document.body.innerHTML = "";
});

it("still holds the measured range when a later probe finds no caret", () => {
  const { scroller, result, layout, doc, held, moveText } = heldLetter();
  result.current.rememberReadingAnchor("a", held);
  moveText(114);
  const anchor = result.current.readingAnchor.current;
  doc.caretRangeFromPoint = () => null;
  result.current.rememberReadingAnchor("a", anchor);
  const landing = readingLanding(scroller, layout, result.current.readingAnchor.current!);
  expect(landing?.top! - landing?.offset!).toBe(300);
  document.body.innerHTML = "";
});
