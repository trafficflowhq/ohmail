/** @vitest-environment jsdom */
/**
 * A stored letter joining the held set between walker reports must still be dropped,
 * its freed room filled with the next hit, without a new walk.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useQuickElsewhere } from "../../src/lists/quick-elsewhere.js";

const world = vi.hoisted(() => {
  const rows: { id: string; date: string }[] = [];
  for (let n = 41; n >= 1; n -= 1)
    rows.push({ id: String(n), date: new Date(Date.UTC(2026, 11, 1, 12, Number(n))).toISOString() });
  let held: ReadonlySet<string> = new Set();
  let notify: () => void = () => undefined;
  const walker = {
    length: () => rows.length,
    rowAt: (at: number) => rows[at] ?? null,
    atEnd: () => true,
    atBound: () => false,
    want: vi.fn(),
    further: vi.fn(),
    more: vi.fn(),
    clear: vi.fn(),
    subscribe: (listener: () => void) => {
      notify = listener;
      return () => undefined;
    },
    start: vi.fn(() => notify()),
  };
  const engine = {
    subscribe: () => () => undefined,
    searchIndexRevision: () => 1,
    search: () => ({ items: [] }),
  };
  return {
    engine,
    walker,
    setHeld(next: ReadonlySet<string>) {
      held = next;
    },
    held: () => held,
    notifyWalker: () => notify(),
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

/** Ids from `from` down to `to`, as the rest should list them. */
function run(from: number, to: number): string[] {
  const ids: string[] = [];
  for (let n = from; n >= to; n -= 1) ids.push(String(n));
  return ids;
}
const idsOf = (rows: readonly { id: string }[]): string[] => rows.map((row) => row.id);
async function drain(): Promise<void> {
  await act(async () => undefined);
}
afterEach(() => {
  vi.clearAllMocks();
  world.setHeld(new Set());
});

describe("widening a search shows the next mailbox hit when a stored letter becomes held", () => {
  it("shows the newest forty of the mailbox hits", async () => {
    world.setHeld(new Set());
    const { result } = renderHook(() => useQuickElsewhere("ohbox"));
    await drain();

    expect(idsOf(result.current)).toEqual(run(41, 2));
    expect(world.walker.start).toHaveBeenCalledTimes(1);
  });

  it("drops the newly held letter and fills the room, then keeps the place on a further report", async () => {
    world.setHeld(new Set());
    const { result, rerender } = renderHook(() => useQuickElsewhere("ohbox"));
    await drain();

    world.setHeld(new Set(["41"]));
    rerender();
    await drain();

    expect(idsOf(result.current)).toEqual(run(40, 1));

    world.notifyWalker();
    await drain();
    expect(idsOf(result.current)).toEqual(run(40, 1));
    expect(world.walker.start).toHaveBeenCalledTimes(1);
  });
});
