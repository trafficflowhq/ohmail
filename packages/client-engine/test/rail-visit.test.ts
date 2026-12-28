import { describe, expect, it } from "vitest";
import { MemoryMirrorStore, OhmailEngine, type EngineAdapter, type StoreTimeline } from "../src/index.js";

/**
 * A new History visit gets the store's timeline of THAT visit: the in-flight timeline read is
 * shared within one visit, dropped when a visit resets the store's pages, and kept when a
 * search-only reset narrows a list.
 */

const NOW = new Date("2026-09-23T12:00:00.000Z");

function timelineOf(total: number): StoreTimeline {
  return { total, months: [], undated: total };
}

/** A read that waits for a total; a later ask always gets `later`, so failures never hang. */
function stubAdapter(first: Promise<StoreTimeline>, later: Promise<StoreTimeline>, calls: number[]): EngineAdapter {
  return {
    listMessages: async () => ({ items: [], nextCursor: null }),
    timeline: () => {
      calls.push(1);
      return calls.length === 1 ? first : later;
    },
  } as unknown as EngineAdapter;
}

function engineOf(adapter: EngineAdapter): OhmailEngine {
  return new OhmailEngine({ adapter, store: new MemoryMirrorStore(), now: () => NOW });
}

function deferred(): { promise: Promise<StoreTimeline>; resolve: (total: number) => void } {
  let resolve: (total: number) => void = () => {};
  const promise = new Promise<StoreTimeline>((r) => {
    resolve = (total: number) => r(timelineOf(total));
  });
  return { promise, resolve };
}

describe("the timeline of a new visit", () => {
  it("a visit reset starts a new read: two visits answer their own totals, each with one request", async () => {
    const first = deferred();
    const second = deferred();
    const calls: number[] = [];
    const engine = engineOf(stubAdapter(first.promise, second.promise, calls));

    const a = engine.timeline();
    await Promise.resolve();
    engine.resetStorePages("all");
    const b = engine.timeline();
    first.resolve(2);
    await expect(a).resolves.toMatchObject({ state: "ready", timeline: { total: 2 } });
    const c = engine.timeline();
    second.resolve(3);
    await expect(c).resolves.toMatchObject({ state: "ready", timeline: { total: 3 } });
    await expect(b).resolves.toMatchObject({ state: "ready", timeline: { total: 3 } });
    expect(calls.length).toBe(2);
  });

  it("an unscoped reset drops the in-flight read too: the next visit asks again", async () => {
    const first = deferred();
    const second = deferred();
    const calls: number[] = [];
    const engine = engineOf(stubAdapter(first.promise, second.promise, calls));

    const a = engine.timeline();
    await Promise.resolve();
    engine.resetStorePages();
    const b = engine.timeline();
    first.resolve(2);
    second.resolve(3);
    await expect(a).resolves.toMatchObject({ state: "ready", timeline: { total: 2 } });
    await expect(b).resolves.toMatchObject({ state: "ready", timeline: { total: 3 } });
    expect(calls.length).toBe(2);
  });

  it("a search-only reset keeps one read shared: two callers await, the adapter is asked once", async () => {
    const first = deferred();
    const second = deferred();
    const calls: number[] = [];
    const engine = engineOf(stubAdapter(first.promise, second.promise, calls));

    const a = engine.timeline();
    await Promise.resolve();
    engine.resetStorePages("search:oak");
    const b = engine.timeline();
    first.resolve(2);
    second.resolve(3);
    await expect(a).resolves.toMatchObject({ state: "ready", timeline: { total: 2 } });
    await expect(b).resolves.toMatchObject({ state: "ready", timeline: { total: 2 } });
    expect(calls.length).toBe(1);
  });
});