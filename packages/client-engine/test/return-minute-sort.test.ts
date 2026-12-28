import type { TriageItemDTO } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import type { EntityReader } from "../src/store.js";
import { triagePiles } from "../src/selectors.js";

/**
 * Each Resurface return time is parsed once per derivation: the sort comparator reads the stamp
 * of both sides on every comparison, so an unmemoised stamp costs a parse per comparison, not
 * per row. A fixture-only reader: triage items, nothing else.
 */
function readerOf(items: TriageItemDTO[]): EntityReader {
  return {
    version: () => 1,
    get: () => undefined,
    list: (type: string) => (type === "triage_item" ? items : []),
  } as unknown as EntityReader;
}

const item = (id: string, resurfaceAt?: string): TriageItemDTO => ({
  id, pile: "bubbled_up", title: id, ...(resurfaceAt ? { resurfaceAt } : {}),
});

/** The derivation inside a Date.parse spy, the count read before the spy is restored. */
function pileCount(items: TriageItemDTO[]): { piles: ReturnType<typeof triagePiles>; calls: number } {
  const parse = vi.spyOn(Date, "parse");
  try {
    return { piles: triagePiles(readerOf(items)), calls: parse.mock.calls.length };
  } finally {
    parse.mockRestore();
  }
}

describe("Resurface: each return time parses once", () => {
  it("orders many bookings by return time with at most one parse per row", () => {
    const items: TriageItemDTO[] = [];
    for (let i = 0; i < 24; i++) {
      items.push(item(String(i), new Date(Date.UTC(2027, 0, 1, 9, 15 * ((i * 7) % 24))).toISOString()));
    }
    const expected = [...items].sort((a, b) => a.resurfaceAt!.localeCompare(b.resurfaceAt!));
    const { piles, calls } = pileCount(items);
    expect(calls, "one parse per row, not per comparison").toBeLessThanOrEqual(items.length);
    expect(piles.resurface.map((e) => e.title)).toEqual(expected.map((e) => e.title));
    expect(piles.resurface.map((e) => e.resurfaceAt)).toEqual(expected.map((e) => e.resurfaceAt));
  });

  it("equal, missing and invalid stamps keep a stable order, and rows carry no memo", () => {
    const early = "2027-01-01T09:00:00.000Z";
    const piles = triagePiles(readerOf([
      item("late", "2027-06-01T09:00:00.000Z"),
      item("missing"),
      item("earlyA", early),
      item("invalid", "not a time"),
      item("earlyB", early),
    ]));
    expect(piles.resurface.map((e) => e.title)).toEqual(["earlyA", "earlyB", "late", "missing", "invalid"]);
    for (const entry of piles.resurface) expect(entry).not.toHaveProperty("backMs");
  });
});