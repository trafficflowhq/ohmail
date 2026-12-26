import { describe, expect, it } from "vitest";
import { compareRanked, type RankedRow } from "../src/search-rank.js";

const row = (id: string, score: number, dateMs: number | null): RankedRow => ({ score, dateMs, id });

const ids = (rows: RankedRow[]): string[] => [...rows].sort(compareRanked).map((r) => r.id);

describe("tied search hits order the same on the device and in the archive", () => {
  it("breaks an equal-score equal-date tie by descending id", () => {
    // SQL_RANK_ORDER ends `m.id desc`; the comparator must agree for both dated ties...
    expect(ids([row("a", 2, 100), row("b", 2, 100)])).toEqual(["b", "a"]);
    // ...and for both undated ones.
    expect(ids([row("a", 2, null), row("b", 2, null)])).toEqual(["b", "a"]);
  });

  it("keeps identical rows tied at zero", () => {
    const only = row("a", 2, 100);
    expect(compareRanked(only, only)).toBe(0);
    expect(ids([only])).toEqual(["a"]);
  });

  it("orders score first, then recency, then descending id", () => {
    const dated = row("a", 2, 100);
    const undated = row("b", 2, null);
    const stronger = row("c", 3, null);
    expect(ids([dated, undated, stronger])).toEqual(["c", "a", "b"]);
  });
});