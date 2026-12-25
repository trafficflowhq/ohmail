/** @vitest-environment jsdom */
/**
 * Once a search hit is part of the open list, the rest under its words must not repeat it: the held set the list
 * publishes replaces the empty one, and the rest is asked and merged again around the new set.
 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useQuickElsewhere } from "../../src/lists/quick-elsewhere.js";

const world = vi.hoisted(() => {
  /* Many synthetic matches, newest first by date, numeric ids counting down from the oldest letter to the first. */
  const pool: { id: string; date: string }[] = [];
  for (let n = 41; n >= 1; n -= 1) pool.push({ id: String(n), date: new Date(n * 60000).toISOString() });
  let held: ReadonlySet<string> = new Set();
  const engine = {
    subscribe: () => () => undefined,
    searchIndexRevision: () => 1,
    search: (
      _words: string,
      opts: {
        limit: number;
        accept: (m: { id: string }) => boolean;
        compare: (a: { id: string }, b: { id: string }) => number;
      },
    ) => {
      const kept = pool.filter((m) => opts.accept(m)).sort(opts.compare);
      return { items: kept.slice(0, opts.limit).map((message) => ({ message })) };
    },
  };
  return {
    engine,
    walker: { subscribe: () => () => undefined, start: vi.fn(), clear: vi.fn() },
    setHeld(next: ReadonlySet<string>) {
      held = next;
    },
    held: () => held,
  };
});

vi.mock("../../src/engine/context.js", () => ({
  useEngineOrNull: () => world.engine,
}));
vi.mock("@ohmail/client-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/client-engine")>()),
  StoreSearchWalker: vi.fn(() => world.walker),
}));
vi.mock("../../src/lists/quick-find.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lists/quick-find.js")>()),
  useQuickStore: () => ({ quickHeld: world.held }),
  useQuickState: () => ({ words: "fern", widened: true }),
}));

/** Ids from `from` down to `to`, as the rest should list them. */
function run(from: number, to: number): string[] {
  const ids: string[] = [];
  for (let n = from; n >= to; n -= 1) ids.push(String(n));
  return ids;
}
const idsOf = (rows: readonly { id: string }[]): string[] => rows.map((row) => row.id);

afterEach(() => {
  vi.clearAllMocks();
  world.setHeld(new Set());
});

describe("a search hit does not repeat after it enters the open list", () => {
  it("drops the hit the new held set names and shows the letter below it", () => {
    world.setHeld(new Set());
    const { result, rerender } = renderHook(() => useQuickElsewhere("ohbox"));

    expect(idsOf(result.current)).toEqual(run(41, 2));

    world.setHeld(new Set(["41"]));
    rerender();

    expect(idsOf(result.current)).toEqual(run(40, 1));
  });

  it("recovers every id again and keeps one walker for every rerender", () => {
    world.setHeld(new Set());
    const { result, rerender } = renderHook(() => useQuickElsewhere("ohbox"));
    expect(idsOf(result.current)).toEqual(run(41, 2));

    world.setHeld(new Set(["41"]));
    rerender();
    expect(idsOf(result.current)).toEqual(run(40, 1));

    world.setHeld(new Set());
    rerender();
    expect(idsOf(result.current)).toEqual(run(41, 2));

    expect(world.walker.start).toHaveBeenCalledTimes(1);
  });
});
