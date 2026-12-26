/** @vitest-environment jsdom */
/** A widening search compares every match: each arrival is read at most once per sort, and the widened list
stays the very same rows in the same order as a plain store order. */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { storeInstantOf } from "@ohmail/client-engine";
import { useQuickElsewhere } from "../../src/lists/quick-elsewhere.js";
const world = vi.hoisted(() => {
  type Row = { id: string; sortAt: string | null; date: string | null };
  let reads = 0;
  let snapshot = 0;
  let held: ReadonlySet<string> = new Set();
  let pool: Row[] = [];
  const engine = {
    subscribe: () => () => undefined,
    searchIndexRevision: () => 1,
    search: (
      _words: string,
      opts: { limit: number; accept: (m: Row) => boolean; compare: (a: Row, b: Row) => number },
    ) => {
      const kept = pool.filter((m) => opts.accept(m));
      reads = 0;
      const sorted = [...kept].sort(opts.compare);
      snapshot = reads;
      return { items: sorted.slice(0, opts.limit).map((message) => ({ message })) };
    },
  };
  return {
    engine,
    walker: { subscribe: () => () => undefined, start: vi.fn(), clear: vi.fn() },
    fill(size: number) {
      pool = [];
      for (let i = 0; i < size; i += 1) {
        const iso = new Date(1700000000000 + 60000 * ((i * 7919) % size)).toISOString();
        pool.push({
          id: String(i),
          sortAt: i % 3 === 2 ? "bad" : null,
          get date(): string | null {
            reads += 1;
            return i % 4 === 3 ? null : iso;
          },
        });
      }
    },
    setPool: (rows: Row[]) => {
      pool = rows;
    },
    setHeld: (next: ReadonlySet<string>) => {
      held = next;
    },
    rows: () => pool,
    readsAt: () => snapshot,
    held: () => held,
  };
});
vi.mock("../../src/engine/context.js", () => ({ useEngineOrNull: () => world.engine }));
vi.mock("@ohmail/client-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/client-engine")>()),
  StoreSearchWalker: vi.fn(() => world.walker),
}));
vi.mock("../../src/lists/quick-find.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lists/quick-find.js")>()),
  useQuickStore: () => ({ quickHeld: world.held }),
  useQuickState: () => ({ words: "fern", widened: true }),
}));
/** The same order the list itself gives: arrival down, then id down. */
function byStoreOrder(a: { id: string }, b: { id: string }): number {
  const at = storeInstantOf(b) - storeInstantOf(a);
  return at !== 0 ? at : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}
/** The very same rows, in the very same order, and no more. */
function sameRows(rows: readonly { id: string }[], reference: readonly { id: string }[]): void {
  expect(rows.length).toBe(reference.length);
  reference.forEach((row, at) => expect(rows[at]).toBe(row));
}
afterEach(() => {
  vi.clearAllMocks();
  world.setHeld(new Set());
});
describe("a widening search reads each arrival once per sort", () => {
  it("reads at most one date per row on small and large draws", () => {
    for (const size of [8, 64]) {
      world.fill(size);
      world.setHeld(new Set());
      const { result } = renderHook(() => useQuickElsewhere("ohbox"));
      expect(world.readsAt()).toBeLessThanOrEqual(size);
      sameRows(result.current, [...world.rows()].sort(byStoreOrder).slice(0, 40));
    }
  });
  it("keeps tied order and leaves the held letter out", () => {
    const first = { id: "a", date: "2024-01-01T00:00:00.000Z", sortAt: null };
    const second = { id: "b", date: "2024-01-01T00:00:00.000Z", sortAt: null };
    const newerHeld = { id: "c", date: "2024-06-01T00:00:00.000Z", sortAt: null };
    world.setPool([first, second, newerHeld]);
    world.setHeld(new Set(["c"]));
    const { result } = renderHook(() => useQuickElsewhere("ohbox"));
    sameRows(result.current, [second, first]);
  });
});
