/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { pressEnters, type ThreadDomNames } from "../../src/reading/reader-seen.js";

/**
 * A press on a link is a press on a control, not on reading: it never enters the preview read timer.
 * This covers the ordinary hyperlink, the app link awaiting a destination (its class, no href yet),
 * and the words inside any of them — with today's names and with handed ones.
 */

const HANDED: ThreadDomNames = {
  from: "[data-read-from]",
  body: "[data-read-body]",
  stops: "[data-read-stop]",
  stopsRoot: "[data-read-column]",
};

function scene(): {
  scroller: HTMLElement;
  words: HTMLElement;
  link: HTMLElement;
  word: HTMLElement;
  ask: HTMLElement;
} {
  const scroller = document.createElement("div");
  const panel = document.createElement("article");
  panel.dataset.convId = "one";
  const words = document.createElement("p");
  words.textContent = "a plain paragraph";
  const link = document.createElement("a");
  link.setAttribute("href", "#part");
  const word = document.createElement("span");
  word.textContent = "a word in the link";
  link.appendChild(word);
  const ask = document.createElement("a");
  ask.className = "msg-link";
  panel.append(words, link, ask);
  scroller.appendChild(panel);
  return { scroller, words, link, word, ask };
}

describe("pressEnters over a link", () => {
  it("a link, its words and the link without a destination do not enter", () => {
    const { scroller, link, word, ask } = scene();
    expect(pressEnters(scroller, word)).toBe(false);
    expect(pressEnters(scroller, link)).toBe(false);
    expect(pressEnters(scroller, ask)).toBe(false);
  });
  it("the same with a column of handed names", () => {
    const { scroller, link, word, ask } = scene();
    expect(pressEnters(scroller, word, HANDED)).toBe(false);
    expect(pressEnters(scroller, link, HANDED)).toBe(false);
    expect(pressEnters(scroller, ask, HANDED)).toBe(false);
  });
  it("ordinary text in the panel still enters", () => {
    const { scroller, words } = scene();
    expect(pressEnters(scroller, words)).toBe(true);
  });
});
