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
    updateSearchFocus(focus, "coarse", list, list, { replace: true });
    updateSearchFocus(focus, "coarse", list, searchRoute({ q: "fern" }, "letter-a"), {
      history: "preview",
      entered: true,
    });
    expect(told).not.toHaveBeenCalled();
    expect(focus.read()).toBe(null);
  });

  it("keeps a filter change silent", () => {
    const { focus, told } = makeFocus();
    const list = searchRoute({ q: "fern" });
    updateSearchFocus(focus, "coarse", list, searchRoute({ q: "fern", unread: "1" }), { replace: true });
    expect(told).not.toHaveBeenCalled();
    expect(focus.read()).toBe(null);
  });

  it("still honours an explicit select on touch", () => {
    const { focus, told } = makeFocus();
    const list = searchRoute({ q: "fern" });
    updateSearchFocus(focus, "coarse", list, searchRoute({ q: "fern", unread: "1" }), {
      replace: true,
      selectSearch: true,
    });
    expect(told).toHaveBeenCalledTimes(1);
    expect(focus.read()).toEqual({ select: true });
  });

  it("still asks for focus on a fine pointer", () => {
    const { focus, told } = makeFocus();
    const list = searchRoute({ q: "fern" });
    updateSearchFocus(focus, "fine", list, searchRoute({ q: "fern", unread: "1" }), { replace: true });
    expect(told).toHaveBeenCalledTimes(1);
    expect(focus.read()).toEqual({ select: false });
  });

  it("requests focus when Search is pressed again on touch", () => {
    const { focus, told } = makeFocus();
    const openLetter = searchRoute({ q: "fern" }, "letter-a");
    updateSearchFocus(focus, "coarse", openLetter, searchRoute({}), undefined);
    expect(told).toHaveBeenCalledTimes(1);
    expect(focus.read()).toEqual({ select: false });
  });
});
