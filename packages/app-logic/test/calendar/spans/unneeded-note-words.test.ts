import { describe, expect, it, vi } from "vitest";
import { intlZones, type EventTime } from "@ohmail/cal-core";
import { searchEvents } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
const at = (hour: number): EventTime => ({ kind: "instant", epochMs: Date.UTC(2026, 10, 20, hour) });

const FOLDED_NOTE = "travel budget";

const pair = [
  { id: "a", start: at(9), end: at(9), text: ["Morning sync", "Main office", FOLDED_NOTE] },
  { id: "b", start: at(10), end: at(10), text: ["Morning sync", "Main office", FOLDED_NOTE] },
] as const;

const find = (query: string) =>
  searchEvents({
    query,
    items: pair,
    keyOf: (item) => item.id,
    textOf: (item) => item.text,
    today: "2026-11-20",
    zone: "UTC",
    zones,
  });

/** Runs the search with split observed, then counts splits of the folded note. */
const searchCountingNoteSplits = (query: string) => {
  const spy = vi.spyOn(String.prototype, "split");
  let result: ReturnType<typeof find>;
  let noteSplits = 0;
  try {
    result = find(query);
    // Counted before the restore: restoring the spy also clears its recorded contexts.
    noteSplits = spy.mock.contexts.map((ctx: unknown) => String(ctx)).filter((s) => s === FOLDED_NOTE).length;
  } finally {
    spy.mockRestore();
  }
  return { result, noteSplits };
};

describe("a note is split only when the search needs its words", () => {
  it("does not split a note that the title already answers", () => {
    const { result, noteSplits } = searchCountingNoteSplits("m");
    expect(result.hits.map((hit) => hit.key)).toEqual(["a", "b"]);
    expect(result.readAs).toBe("");
    expect(result.unplaced).toBe(0);
    expect(noteSplits).toBe(0);
  });

  it("splits the note exactly once when a later word needs it", () => {
    const { result, noteSplits } = searchCountingNoteSplits("morning budget");
    expect(result.hits.map((hit) => hit.key)).toEqual(["a", "b"]);
    expect(result.readAs).toBe("");
    expect(result.unplaced).toBe(0);
    expect(noteSplits).toBe(1);
  });
});
