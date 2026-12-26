import { describe, expect, it, vi } from "vitest";
import { createFeed } from "../../src/host/feed.js";
import type { Route } from "../../src/frame/contract.js";
import { updateSearchFocus } from "../../src/frame/search-focus.js";

const searchRoute = (words: Readonly<Record<string, string>>, open: string | null = null): Route => ({
  place: "search",
  sub: null,
  open,
  stage: null,
  words,
});

const PHONE = { pointer: "coarse", rail: "dock" } as const;
const UNFOLDED = { pointer: "coarse", rail: "icons" } as const;
const COMPUTER = { pointer: "fine", rail: "words" } as const;
const OHBOX: Route = { place: "ohbox", sub: null, open: null, stage: null, words: {} };

function makeFocus() {
  const focus = createFeed<{ readonly select: boolean } | null>(null);
  const told = vi.fn(() => focus.read());
  focus.subscribe(told);
  return { focus, told };
}

describe("search focus on touch", () => {
  it("keeps a tap on a result silent", () => {
    const { focus, told } = makeFocus();
    const list = searchRoute({ q: "fern" });
    // The two calls a tap makes: the query replaces itself, then the letter opens as a preview.
    updateSearchFocus(focus, PHONE, list, list, { replace: true });
    updateSearchFocus(focus, PHONE, list, searchRoute({ q: "fern" }, "letter-a"), {
      history: "preview",
      entered: true,
    });
    expect(told).not.toHaveBeenCalled();
    expect(focus.read()).toBe(null);
  });

  it("keeps a filter change silent", () => {
    const { focus, told } = makeFocus();
    const list = searchRoute({ q: "fern" });
    updateSearchFocus(focus, PHONE, list, searchRoute({ q: "fern", unread: "1" }), { replace: true });
    expect(told).not.toHaveBeenCalled();
    expect(focus.read()).toBe(null);
  });

  it("still honours an explicit select on touch", () => {
    const { focus, told } = makeFocus();
    const list = searchRoute({ q: "fern" });
    updateSearchFocus(focus, PHONE, list, searchRoute({ q: "fern", unread: "1" }), {
      replace: true,
      selectSearch: true,
    });
    expect(told).toHaveBeenCalledTimes(1);
    expect(focus.read()).toEqual({ select: true });
  });

  it("still asks for focus on a fine pointer", () => {
    const { focus, told } = makeFocus();
    const list = searchRoute({ q: "fern" });
    updateSearchFocus(focus, COMPUTER, list, searchRoute({ q: "fern", unread: "1" }), { replace: true });
    expect(told).toHaveBeenCalledTimes(1);
    expect(focus.read()).toEqual({ select: false });
  });

  it("requests focus when Search is pressed again on touch", () => {
    const { focus, told } = makeFocus();
    const openLetter = searchRoute({ q: "fern" }, "letter-a");
    updateSearchFocus(focus, PHONE, openLetter, searchRoute({}), undefined);
    expect(told).toHaveBeenCalledTimes(1);
    expect(focus.read()).toEqual({ select: false });
  });

  it("opens ready to type on the phone, and leaves the keyboard down where a rail stands", () => {
    const phone = makeFocus();
    updateSearchFocus(phone.focus, PHONE, OHBOX, searchRoute({}), { whole: true });
    expect(phone.focus.read()).toEqual({ select: false });
    const unfolded = makeFocus();
    updateSearchFocus(unfolded.focus, UNFOLDED, OHBOX, searchRoute({}), { whole: true });
    expect(unfolded.focus.read()).toBe(null);
    // Coming back from the calendar to a mail that stood on Search is no press on Search.
    const back = makeFocus();
    updateSearchFocus(back.focus, PHONE, { ...OHBOX, place: "agenda" }, searchRoute({ q: "fern" }));
    expect(back.focus.read()).toBe(null);
    // A result that is opened, and the way back from one, ask for nothing.
    const read = makeFocus();
    updateSearchFocus(read.focus, PHONE, OHBOX, searchRoute({ q: "fern" }, "letter-a"));
    updateSearchFocus(read.focus, PHONE, searchRoute({ q: "fern" }, "letter-a"), searchRoute({ q: "fern" }), {
      history: "dismiss-preview",
    });
    expect(read.told).not.toHaveBeenCalled();
  });
});
