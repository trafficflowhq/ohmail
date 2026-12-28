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

const COMPUTER = { pointer: "fine", rail: "words" } as const;

function makeFocus() {
  const focus = createFeed<{ readonly select: boolean } | null>(null);
  const told = vi.fn(() => focus.read());
  focus.subscribe(told);
  return { focus, told };
}

describe("the search box keeps no focus when a result opens", () => {
  it("drops the focus request when a preview opens after a list replacement", () => {
    const { focus, told } = makeFocus();
    const list = searchRoute({ q: "fern" });
    // A result press makes the list replace itself, then opens the letter as a preview.
    updateSearchFocus(focus, COMPUTER, list, list, { replace: true });
    updateSearchFocus(focus, COMPUTER, list, searchRoute({ q: "fern" }, "letter-a"), {
      history: "preview",
      entered: true,
    });
    // The preview supersedes the request still waiting for the field.
    expect(told).toHaveBeenCalledTimes(2);
    expect(focus.read()).toBe(null);
  });

  it("still asks for focus on a plain list replacement on a computer", () => {
    const { focus, told } = makeFocus();
    const list = searchRoute({ q: "fern" });
    updateSearchFocus(focus, COMPUTER, list, list, { replace: true });
    expect(told).toHaveBeenCalledTimes(1);
    expect(focus.read()).toEqual({ select: false });
  });
});
