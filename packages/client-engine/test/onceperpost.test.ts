import { describe, expect, it, vi } from "vitest";
import { EngineWindowed } from "../src/engine/windowed.js";

// One date per fixture row, all UTC midnight, so only a row's own time counts as a parse.
const FRESH = "2026-12-28T00:00:00Z";
const TIE = "2026-09-29T00:00:00Z"; // the age cutoff itself
const OLD = "2026-09-28T00:00:00Z";
const CUTOFF_MS = Date.parse(TIE);
const FIXTURE_DATES = new Set([FRESH, TIE, OLD]);

interface FixtureRow {
  id: string;
  seq: number;
  entity: { date: string };
}

interface FixtureWrites {
  type: string;
  id: string;
}

async function run(rows: FixtureRow[]): Promise<{ answer: boolean; writes: FixtureWrites[][]; parses: number }> {
  const writes: FixtureWrites[][] = [];
  const receiver = {
    storePolicy: { mode: "windowed" as const, days: 90, minRows: 1, maxRows: 2 },
    store: {
      entries: (type: string) => (type === "message" ? rows : []),
      stampExcept: () => 1,
      prune: async (victims: FixtureWrites[]) => {
        writes.push(victims);
      },
    },
    // The numeric cutoff, computed outside the spy so the stub itself never parses.
    ageFloor: () => CUTOFF_MS,
    pinnedMessageIds: () => new Set<string>(),
    cascadeVictims: () => [],
    cutlineGen: 0,
    prunedAtStamp: 0,
    prunedAtCutline: 0,
  };
  const proto = EngineWindowed.prototype as unknown as {
    pruneMailWindow(grace: number): Promise<boolean>;
  };
  const spy = vi.spyOn(Date, "parse"); // keeps the real implementation
  try {
    const answer = await proto.pruneMailWindow.call(receiver, 10);
    const parses = spy.mock.calls.filter(([value]) => typeof value === "string" && FIXTURE_DATES.has(value)).length;
    return { answer, writes, parses };
  } finally {
    spy.mockRestore();
  }
}

describe("the mail window pass", () => {
  it("ranks each letter once, keeps the tie in input order, evicts the rest", async () => {
    const result = await run([
      { id: "fresh", seq: 1, entity: { date: FRESH } },
      { id: "tie-earlier", seq: 1, entity: { date: TIE } },
      { id: "tie-later", seq: 1, entity: { date: TIE } },
      { id: "older", seq: 1, entity: { date: OLD } },
    ]);
    expect(result.answer).toBe(true);
    expect(result.writes).toEqual([[
      { type: "message", id: "tie-later" },
      { type: "message", id: "older" },
    ]]);
    expect(result.parses).toBe(4);
  });

  it("writes nothing and parses nothing for a single letter under the floor", async () => {
    const result = await run([{ id: "fresh", seq: 1, entity: { date: FRESH } }]);
    expect(result.answer).toBe(false);
    expect(result.writes).toEqual([]);
    expect(result.parses).toBe(0);
  });
});