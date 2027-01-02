// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
vi.mock("../../src/search/keys.js", () => ({ useSearchKeys: () => {} }));
import { HttpAdapter, MemoryMirrorStore, OhmailEngine } from "@ohmail/client-engine";
import { useSearchList } from "../../src/search/search-list.js";

const t = (key: string) => key;
const boxRef = { current: null };
const scrollerRef = { current: null };
const notTyped = () => false;
function world() {
  const pages: unknown[] = [];
  const writes: unknown[] = [];
  const engine = new OhmailEngine({
    store: new MemoryMirrorStore(),
    adapter: new HttpAdapter({ baseUrl: "https://mail.example" }),
    serverSearch: async (query, opts) => {
      if (opts.parts === "page") pages.push([query, opts.filters]);
      return { items: [], total: 0, ms: 0 };
    },
  });
  type Route = { q: string; files?: string; folder?: string; open?: string };
  const onRefine = (words: Readonly<Record<string, string>>) => writes.push(words);
  const view = renderHook(
    ({ open = null, ...words }: Route) =>
      useSearchList({
        engine,
        scope: false,
        query: words.q,
        onQuery: () => {},
        onOpen: () => {},
        onExit: "none",
        searchBy: "words",
        boxRef,
        scrollerRef,
        t,
        linkWords: words,
        openId: open,
        localStore: true,
        typedSince: notTyped,
        onRefine,
      }),
    { initialProps: { q: "invoice" } as Route },
  );
  return { ...view, writes, pages };
}

it("a mounted list keeps the hand-picked facet across repeated Back and Forward", async () => {
  const w = world();
  const base = { q: "invoice" };
  const open = { ...base, open: "letter" };
  w.rerender(open);
  act(() => w.result.current.pick({ group: "refine" }));
  expect(w.writes).toHaveLength(1);
  const refined = { ...open, files: "1" };
  w.rerender(refined);
  w.rerender(base);
  expect(w.result.current.filtered).toBe(true);
  w.rerender(refined);
  expect(w.result.current.filtered).toBe(true);
  w.rerender(base);
  expect(w.result.current.filtered).toBe(true);
  expect(w.writes).toHaveLength(1);
});

it("a link with new words and a facet makes only one page request", async () => {
  const w = world();
  await vi.waitFor(() => expect(w.pages).toEqual([["invoice", undefined]]));
  w.pages.length = 0;
  w.rerender({ q: "contract", folder: "Projects" });
  await vi.waitFor(() => expect(w.pages.some((p) => (p as unknown[])[0] === "contract")).toBe(true));
  expect(w.pages).toEqual([["contract", { folder: "Projects" }]]);
  expect(w.writes).toHaveLength(0);
});
