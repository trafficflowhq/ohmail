/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FrameHost, Route, WindowFacts } from "../../src/frame/contract.js";
import { HOME, useFrameAddress } from "../../src/frame/frame-address.js";
import { fragmentOf, routeOf } from "../../src/frame/route.js";

const plain = {
  q: "estimate",
  folder: "",
  sender: "",
  files: "",
  who: "",
  dir: "",
  unread: "",
  since: "",
  until: "",
  before: "",
};

interface Searches {
  read(route: Route): Route;
  keep(here: Route, next: Route): Route;
}

function host() {
  const write = vi.fn();
  const frame = {
    capabilities: { products: "both" },
    features: {
      calendar: { places: { calsearch: {} } },
      places: { ohbox: {}, search: {} },
    },
    device: { address: { subscribe: () => () => undefined, read: () => "", write } },
  };
  return frame as unknown as FrameHost;
}

function searches() {
  const { result } = renderHook(() => useFrameAddress(host(), {} as WindowFacts, null));
  return result.current.searches as Searches;
}

/** Widen a folder search, then walk every preview open one after another. */
function walk(s: Searches) {
  const list = s.keep({ ...HOME, place: "folder" }, { ...HOME, place: "search", words: { ...plain } });
  const listKey = list.words.local;
  let here = list;
  const previews: Route[] = [];
  for (let i = 0; i < 100; i++) {
    here = s.keep(here, { ...HOME, place: "search", open: `m${i}`, words: { ...plain } });
    previews.push(here);
  }
  return { first: fragmentOf(list), listKey, previews };
}

afterEach(cleanup);

describe("walking a long set of search previews", () => {
  it("keeps every preview on the one question the list asked", () => {
    const s = searches();
    const { first, listKey, previews } = walk(s);
    expect(s.read(routeOf(first)).words.q).toBe("estimate");
    const keys = new Set(previews.map((p) => p.words.local));
    expect(keys.size).toBe(1);
    expect([...keys][0]).not.toBe(listKey);
    expect(previews.map((p) => p.open)).toEqual(Array.from({ length: 100 }, (_, i) => `m${i}`));
  });

  it("gives a changed filter its own question and leaves the previews whole", () => {
    const s = searches();
    const { first, previews } = walk(s);
    const last = previews[previews.length - 1];
    const lastFragment = fragmentOf(last);
    const changed = s.keep(last, {
      ...HOME,
      place: "search",
      open: "m99",
      words: { ...plain, unread: "1" },
    });
    expect(changed.words.local).toBeDefined();
    expect(changed.words.local).not.toBe(last.words.local);
    expect(s.read(routeOf(lastFragment)).words.unread).toBe("");
    expect(s.read(routeOf(fragmentOf(changed))).words.unread).toBe("1");
    expect(lastFragment).not.toContain("estimate");
    expect(fragmentOf(changed)).not.toContain("estimate");
    expect(s.read(routeOf(first)).words.q).toBe("estimate");
  });
});
