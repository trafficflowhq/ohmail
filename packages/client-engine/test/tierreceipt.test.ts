/**
 * AN ANSWER OF ANOTHER TIER IS ANOTHER MATCH SET: a question whose page answered one tier gets its count from a
 * later estimate or summary of the SAME tier only. A tier that differs counts a different set of matches, so its
 * answer is ignored whole (facets and all): the page's own count stands.
 */
import { describe, expect, it, vi } from "vitest";
import type { OhmailEngine, ServerEstimateOutcome, ServerSearchOpts, ServerSearchOutcome } from "../src/engine.js";
import { StoreSearchWalker } from "../src/store-timeline.js";
import { storeMessage } from "./helpers/fake-store.js";

type Part = "page" | "estimate" | "summary";

/** The page one of the miss: exact tier, empty, cut by its time, nothing counted. */
const emptyPage = (): ServerSearchOutcome => ({
  state: "ready", items: [], total: 0, totalExact: true, tier: "exact", nextCursor: null, bounded: false,
  ms: 1, indexed: null, facets: null, grouped: true, conversations: 0, partial: "time",
});

const estimateOf = (tier: "exact" | "similar", total: number, totalExact: boolean): ServerEstimateOutcome => ({
  state: "ready", total, totalExact, totalEstimate: null, tier, ms: 1, indexed: null, facets: null, grouped: true,
  conversations: total,
});

const summaryOf = (tier: "exact" | "similar", total: number): ServerSearchOutcome => ({
  state: "ready", items: [], total, totalExact: true, tier, nextCursor: null, bounded: false, ms: 1,
  indexed: null, facets: null, grouped: true, conversations: total,
});

/** The stub: no page cache, the server search available, each part answered from the map; every ask recorded. */
const stubEngine = (
  answers: Record<Part, ServerSearchOutcome | ServerEstimateOutcome>, asked: ServerSearchOpts[],
): OhmailEngine => ({
  resetStorePages: (): void => undefined,
  serverSearchAvailable: (): boolean => true,
  pageSearch: async (): Promise<ServerSearchOutcome> => answers.page as ServerSearchOutcome,
  searchServer: async (_query: string, opts: ServerSearchOpts): Promise<ServerSearchOutcome | ServerEstimateOutcome> => {
    asked.push(opts);
    return answers[opts.parts ?? "page"]!;
  },
} as unknown as OhmailEngine);

const run = async (engine: OhmailEngine): Promise<StoreSearchWalker> => {
  const walker = new StoreSearchWalker(engine);
  vi.useFakeTimers();
  try {
    walker.start({ query: "invoce" }, () => [], 0);
    await vi.advanceTimersByTimeAsync(0);
    return walker;
  } finally {
    walker.stop();
    vi.useRealTimers();
  }
};

describe("a later answer of another tier", () => {
  it("an estimate in the guess tier is ignored whole: the zero stands, no summary follows", async () => {
    const asked: ServerSearchOpts[] = [];
    const engine = stubEngine({ page: emptyPage(), estimate: estimateOf("similar", 7, true), summary: summaryOf("exact", 0) }, asked);
    const walker = await run(engine);
    expect(walker.length(), "no row was walked").toBe(0);
    expect(walker.info()?.tier, "the tier stays the page's").toBe("exact");
    expect(walker.info()?.total, "the guess tier's seven are not read").toBe(0);
    expect(asked.map((o) => o.parts), "one follow-up, and no summary after the mismatched one").toEqual(["estimate"]);
  });

  it("a summary in the guess tier is ignored after a matching inexact estimate: the zero stands", async () => {
    const asked: ServerSearchOpts[] = [];
    const engine = stubEngine({ page: emptyPage(), estimate: estimateOf("exact", 0, false), summary: summaryOf("similar", 7) }, asked);
    const walker = await run(engine);
    expect(walker.info()?.total, "the guess tier's seven are not read").toBe(0);
    expect(asked.map((o) => o.parts), "the matching estimate is followed by its summary").toEqual(["estimate", "summary"]);
  });

  it("control: matching tiers still update the count from the estimate", async () => {
    const page: ServerSearchOutcome = {
      state: "ready", items: [storeMessage(3)], total: 1, totalExact: false, tier: "exact", nextCursor: null,
      bounded: false, ms: 1, indexed: null, facets: null, grouped: true, conversations: 1,
    };
    const asked: ServerSearchOpts[] = [];
    const engine = stubEngine({ page, estimate: estimateOf("exact", 7, true), summary: summaryOf("exact", 7) }, asked);
    const walker = await run(engine);
    expect(walker.info()?.total, "the matching estimate's count lands").toBe(7);
    expect(walker.info()?.totalExact).toBe(true);
  });
});