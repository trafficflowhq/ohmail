/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { readingLanding, useThreadPosition } from "../../src/reader/reading-place.js";

/**
 * A letter frame that starts just under the reading line must still be probed from its top: with the old
 * start the frame was skipped entirely, so a picture loading below the line pushed the visible text down and
 * the column kept the letter's old top instead of the first visible paragraph.
 */

afterEach(cleanup);

const box = (top: number, width: number, height: number) =>
  ({ top, bottom: top + height, left: 0, right: width, width, height, x: 0, y: top }) as DOMRect;

it("holds the first visible paragraph of a frame that starts under the reading line", () => {
  const scroller = document.createElement("div");
  scroller.getBoundingClientRect = () => box(0, 800, 500);
  scroller.scrollTop = 200;
  Object.defineProperty(scroller, "scrollHeight", { value: 3000 });
  const article = document.createElement("article");
  const frame = document.createElement("iframe");
  frame.className = "mb-frame";
  article.append(frame);
  scroller.append(article);
  document.body.append(scroller);

  let frameTop = 16;
  frame.getBoundingClientRect = () => box(frameTop, 500, 900);
  const doc = frame.contentDocument!;
  const text = doc.createTextNode("the first paragraph of the letter");
  doc.body.append(text);
  let textTop = 40;
  const range = doc.createRange();
  range.setStart(text, 0);
  range.collapse(true);
  range.getBoundingClientRect = () => box(textTop, 200, 18);
  const caret = vi.fn(() => range);
  doc.caretRangeFromPoint = caret;
  doc.elementFromPoint = () => doc.body;

  const { result } = renderHook(() => useThreadPosition(scroller, true, () => undefined, { current: null }));
  const at = new Map([["a", { letter: article, top: 150, bottom: 1200 }]]);
  const layout = { at, line: 14, view: 500, farEdge: 250 };
  result.current.layout.current = layout;

  // The paragraph sits at 40 in the frame document while the reading line is recorded.
  result.current.rememberReadingAnchor();
  // The picture below loads and the paragraph moves down; the hold must follow it.
  textTop = 140;
  const landing = readingLanding(scroller, layout, result.current.readingAnchor.current!);
  expect(landing?.top! - landing?.offset!).toBe(300);

  // A frame wholly below the view is never probed: the reading line falls back to the letter's own top.
  caret.mockClear();
  frameTop = 510;
  result.current.rememberReadingAnchor();
  expect(caret).not.toHaveBeenCalled();
  const below = readingLanding(scroller, layout, result.current.readingAnchor.current!);
  expect(below?.top! - below?.offset!).toBe(200);

  document.body.innerHTML = "";
});
