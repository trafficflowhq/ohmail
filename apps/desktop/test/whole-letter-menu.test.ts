/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { selectWholeLetter } from "@ohmail/app/reader";
import { onLinkMenu, openLetterMenu } from "../src/engine-menu.js";

/*
 * Menu key over a letter with the whole letter selected and the focus still on its garden link: the selection wins.
 * The menu must be the letter's own (Copy for the selected text, Select all), not the link's alone. With nothing
 * selected the keyboard menu over that focused link stays the link menu.
 */
const HTML = '<p>notes</p><p><a href="https://garden.test/plan">the garden plan</a></p>';

function letterFrame() {
  const frame = document.createElement("iframe");
  frame.className = "mb-frame";
  document.body.appendChild(frame);
  const inner = frame.contentDocument!;
  inner.body.innerHTML = HTML;
  frame.getBoundingClientRect = () =>
    ({ left: 100, top: 50, right: 700, bottom: 450, width: 600, height: 400, x: 100, y: 50, toJSON: () => {} }) as DOMRect;
  Object.defineProperty(document, "activeElement", { value: frame, configurable: true });
  const anchor = inner.querySelector("a")!;
  anchor.focus();
  return { frame, inner, anchor };
}

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "activeElement");
  for (const frame of document.querySelectorAll("iframe.mb-frame")) frame.remove();
});

describe("the keyboard menu over a letter with the whole letter selected", () => {
  it("offers the letter, not the focused link, while a selection is held", () => {
    const { frame, inner, anchor } = letterFrame();
    const spy = vi.fn();
    const stop = onLinkMenu(spy);
    try {
      selectWholeLetter(frame);
      const selection = inner.getSelection()!;
      expect(selection.toString()).toContain("notes");
      expect(selection.toString()).toContain("the garden plan");
      expect(inner.activeElement, "selecting does not move the focus off the link").toBe(anchor);

      openLetterMenu(document, null);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toEqual(
        expect.objectContaining({ link: null, image: null, letter: frame }),
      );
    } finally {
      stop();
    }
  });

  it("keeps the link menu once the selection is cleared", () => {
    const { frame, inner, anchor } = letterFrame();
    const spy = vi.fn();
    const stop = onLinkMenu(spy);
    try {
      selectWholeLetter(frame);
      inner.getSelection()?.removeAllRanges();
      openLetterMenu(document, null);
      expect(spy).toHaveBeenCalledTimes(1);
      const menu = spy.mock.calls[0][0];
      expect(menu.link?.address).toBe("https://garden.test/plan");
      expect(menu.link?.anchor).toBe(anchor);
      expect(menu.letter ?? null).toBeNull();
    } finally {
      stop();
    }
  });
});