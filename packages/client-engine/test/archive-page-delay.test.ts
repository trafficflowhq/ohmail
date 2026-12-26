import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import { OhmailEngine, StoreTimelineWalker } from "../src/index.js";

/**
 * A missing page is asked again once the retry wait has elapsed, on a clock a correction cannot
 * move backwards. Measured red before: the wall clock went back by a day, the wait never ended,
 * and the page stayed missing.
 */

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function engineStub(asks: number[]): OhmailEngine {
  const items = Array.from({ length: 50 }, (_, k): EngineMessage => ({
    id: String(99 - k),
    date: "2026-10-01T00:00:00Z",
  })) as unknown as EngineMessage[];
  return {
    storePagesAvailable: () => true,
    storeChanges: () => 0,
    storePagesRevision: () => 0,
    subscribe: () => () => {},
    resetStorePages: () => {},
    timeline: async () => ({
      state: "ready",
      timeline: { total: 51, undated: 0, months: [{ month: "2026-10", count: 51, first: items[0] }] },
    }),
    peekStorePage: (_scope: string, options: { before?: unknown } = {}) =>
      options.before === undefined ? items : undefined,
    pageStore: async (_scope: string, options: { at: number }) => {
      asks.push(options.at);
      return options.at === 0 ? { state: "ready", items, nextCursor: null } : { state: "failed" };
    },
  } as unknown as OhmailEngine;
}

describe("a missing page after the retry wait", () => {
  it("comes back at the wait's end even when the wall clock went back", async () => {
    let wall = 10_000_000;
    let perf = 0;
    const asks: number[] = [];
    const wallSpy = vi.spyOn(Date, "now").mockImplementation(() => wall);
    const perfSpy = vi.spyOn(performance, "now").mockImplementation(() => perf);
    try {
      const walker = new StoreTimelineWalker(engineStub(asks));
      walker.start();
      await settle();
      expect(asks).toEqual([0]);
      walker.want(50, 51);
      await settle();
      expect(asks).toEqual([0, 50]);
      expect(walker.pagesFailing()).toBe(true);
      wall = 9_000_000;
      perf = 4999;
      walker.want(50, 51);
      await settle();
      expect(asks, "nothing asked before the wait has elapsed").toEqual([0, 50]);
      perf = 5000;
      walker.want(50, 51);
      await settle();
      expect(asks).toEqual([0, 50, 50]);
      walker.stop();
    } finally {
      wallSpy.mockRestore();
      perfSpy.mockRestore();
    }
  });
});