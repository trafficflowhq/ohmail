/**
 * A search whose last relevance page came back cut at its top-K says so: the first page read the
 * count while the end was still ahead, and the bound it left behind is replaced once the walk meets
 * the cut. A walk that meets no cut keeps the first page's reading.
 */
import { describe, expect, it, vi } from "vitest";
import type { OhmailEngine, ServerSearchOutcome } from "../src/engine.js";
import { StoreSearchWalker } from "../src/store-timeline.js";
import { storeMessage } from "./helpers/fake-store.js";

const rowsOf = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => storeMessage(from + i));

const pageOf = (
  items: ReturnType<typeof rowsOf>, next: string | null, bounded: boolean, total: number,
): ServerSearchOutcome => ({
  state: "ready", items, total, totalExact: true, tier: "exact", nextCursor: next, bounded,
  ms: 1, indexed: null, facets: null, grouped: true, conversations: total,
});

/** The stub: pages by cursor, the same rows peeked back by cursor, the count parts refused. */
const stubEngine = (first: ServerSearchOutcome, last: ServerSearchOutcome): OhmailEngine => ({
  resetStorePages: (): void => undefined,
  storePagesRevision: (): number => 0,
  serverSearchAvailable: (): boolean => true,
  pageSearch: async (_key: unknown, opts: { cursor?: string | null }): Promise<ServerSearchOutcome> =>
    (opts.cursor == null ? first : last),
  peekSearchPage: (_key: unknown, cursor: string | null) => itemsOf(cursor == null ? first : last),
  searchServer: async (): Promise<ServerSearchOutcome> => ({ state: "unavailable" }),
} as unknown as OhmailEngine);

const itemsOf = (o: ServerSearchOutcome) => (o.state === "ready" ? o.items : []);

/** Start the question, read page one, walk the next page; every ask runs on the faked clock. */
const walk = async (
  first: ServerSearchOutcome, last: ServerSearchOutcome, between?: (w: StoreSearchWalker) => void,
): Promise<StoreSearchWalker> => {
  const walker = new StoreSearchWalker(stubEngine(first, last));
  vi.useFakeTimers();
  try {
    walker.start({ query: "invoice" }, () => [], 0);
    await vi.advanceTimersByTimeAsync(0);
    between?.(walker);
    walker.more();
    await vi.advanceTimersByTimeAsync(0);
    return walker;
  } finally {
    walker.stop();
    vi.useRealTimers();
  }
};

describe("the last search page's bound", () => {
  it("a later page cut at the end replaces the first page's unbounded reading", async () => {
    const walker = await walk(pageOf(rowsOf(1, 50), "second", false, 120), pageOf(rowsOf(51, 60), null, true, 120), (w) => {
      expect(w.info()?.bounded, "page one left no bound").toBe(false);
    });
    expect(walker.length(), "both pages landed").toBe(60);
    expect(walker.atEnd(), "the last page carried no cursor").toBe(true);
    expect(walker.info()).toMatchObject({ bounded: true, total: 120, totalExact: true });
  });

  it("a walk that meets no cut keeps the first page's reading", async () => {
    const walker = await walk(pageOf(rowsOf(1, 50), "second", false, 60), pageOf(rowsOf(51, 60), null, false, 60));
    expect(walker.info()).toMatchObject({ bounded: false, total: 60, totalExact: true });
  });
});