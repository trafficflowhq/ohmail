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
const OHBOX: Route = { place: "ohbox", sub: null, open: null, stage: null, words: {} };

function makeFocus() {
  const focus = createFeed<{ readonly select: boolean } | null>(null);
  const told = vi.fn(() => focus.read());
  focus.subscribe(told);
  return { focus, told };
}

describe("a second press before Search mounts", () => {
  it("drops the request when another press wins before the field draws", () => {
    const { focus, told } = makeFocus();
    updateSearchFocus(focus, PHONE, OHBOX, searchRoute({}), { whole: true });
    expect(focus.read()).toEqual({ select: false });
    // Second press to another place: the first request never reaches a field, so it must not.
    updateSearchFocus(focus, PHONE, OHBOX, { ...OHBOX, place: "news" }, { whole: true });
    expect(focus.read()).toBe(null);
    expect(told).toHaveBeenCalledTimes(2);
  });

  it("drops the request when a letter opens over Search", () => {
    const { focus } = makeFocus();
    updateSearchFocus(focus, PHONE, OHBOX, searchRoute({}), { selectSearch: true });
    expect(focus.read()).toEqual({ select: true });
    updateSearchFocus(focus, PHONE, OHBOX, searchRoute({ q: "fern" }, "a"));
    expect(focus.read()).toBe(null);
  });

  it("stays silent when leaving from a feed that asks for nothing", () => {
    const { focus, told } = makeFocus();
    updateSearchFocus(focus, PHONE, OHBOX, { ...OHBOX, place: "news" }, { whole: true });
    expect(focus.read()).toBe(null);
    expect(told).not.toHaveBeenCalled();
  });
});
