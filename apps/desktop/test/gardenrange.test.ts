/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { onLinkMenu, openLetterMenu } from "../src/engine-menu.js";

/*
 * Right-click inside the selected text of a letter: the press point must land within the selected range's own
 * boxes (frame box subtracted) for the letter's menu to win over the link's. The unselected half still gets the
 * link menu.
 */
const HTML = '<p><a href="https://garden.test/plan" target="_blank">the garden plan</a></p>';
const BOX = { left: 100, top: 50, right: 700, bottom: 450, width: 600, height: 400, x: 100, y: 50 };

function letterIn() {
  const frame = document.createElement("iframe");
  frame.className = "mb-frame";
  document.body.appendChild(frame);
  const inner = frame.contentDocument!;
  inner.body.innerHTML = HTML;
  frame.getBoundingClientRect = () => ({ ...BOX, toJSON: () => BOX }) as DOMRect;
  document.elementFromPoint = (x: number, y: number) =>
    x >= BOX.left && x <= BOX.right && y >= BOX.top && y <= BOX.bottom ? frame : document.body;
  const anchor = inner.querySelector("a")!;
  inner.elementFromPoint = () => anchor;
  return { frame, inner, anchor };
}

/** Select the first six characters of the anchor's text and pin that range's boxes to the given rects. */
function selectWord(inner: Document, node: Node, rects: DOMRect[]): void {
  const range = inner.createRange();
  range.setStart(node, 0);
  range.setEnd(node, 6);
  Object.defineProperty(range, "getClientRects", { value: () => rects });
  const selection = inner.getSelection()!;
  Object.defineProperty(selection, "getRangeAt", { value: () => range });
  selection.addRange(range);
}

afterEach(() => {
  Reflect.deleteProperty(document, "elementFromPoint");
  for (const frame of document.querySelectorAll("iframe.mb-frame")) frame.remove();
});

describe("right-click over selected text inside a letter", () => {
  it("keeps the letter's menu where the press lands inside the selection's boxes", () => {
    const { frame, inner, anchor } = letterIn();
    const spy = vi.fn();
    const stop = onLinkMenu(spy);
    try {
      selectWord(inner, anchor.firstChild!, [new DOMRect(130, 72, 46, 18)]);
      openLetterMenu(document, { x: 240, y: 130 });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toEqual(
        expect.objectContaining({ link: null, image: null, letter: frame }),
      );
    } finally {
      stop();
    }
  });

  it("keeps the link menu on the unselected half", () => {
    const { inner, anchor } = letterIn();
    const spy = vi.fn();
    const stop = onLinkMenu(spy);
    try {
      selectWord(inner, anchor.firstChild!, [new DOMRect(130, 72, 46, 18)]);
      openLetterMenu(document, { x: 290, y: 130 });
      expect(spy).toHaveBeenCalledTimes(1);
      const menu = spy.mock.calls[0][0];
      expect(menu.link?.address).toBe("https://garden.test/plan");
      expect(menu.letter ?? null).toBeNull();
    } finally {
      stop();
    }
  });
});