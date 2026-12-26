import { describe, expect, it, vi } from "vitest";
import { intlZones, type EventTime } from "@ohmail/cal-core";
import { searchEvents } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
const at = (hour: number): EventTime => ({ kind: "instant", epochMs: Date.UTC(2026, 10, 20, hour) });

interface Item {
  readonly id: string;
  readonly start: EventTime;
  readonly end: EventTime;
  readonly text: readonly (string | null)[];
}

const find = (query: string, items: readonly Item[]) =>
  searchEvents({
    query,
    items,
    keyOf: (item) => item.id,
    textOf: (item) => item.text,
    today: "2026-11-20",
    zone: "UTC",
    zones,
  });

const pair: readonly Item[] = [
  { id: "a", start: at(9), end: at(9), text: ["Review", "Team"] },
  { id: "b", start: at(10), end: at(10), text: ["Review", "Team"] },
];

describe("word matches are read once per field text while typing", () => {
  it("compares a repeated field against a far query word once", () => {
    const proto = String.prototype;
    const real = proto.startsWith;
    let counted = 0;
    const spy = vi.spyOn(proto, "startsWith").mockImplementation(function (
      this: string,
      searchString: string,
      position?: number,
    ) {
      if (String(this) === "review" && searchString === "mountain") counted++;
      return real.call(this, searchString, position);
    });
    let result: ReturnType<typeof find>;
    try {
      result = find("mountain", pair);
    } finally {
      spy.mockRestore();
    }
    expect(counted).toBe(1);
    expect(result.any).toBe(true);
    expect(result.hits).toEqual([]);
    expect(result.readAs).toBe("");
    expect(result.unplaced).toBe(0);
  });

  it.each([
    { query: "reveiw team", readAs: "review team" },
    { query: "team rev", readAs: "" },
  ])("reads $query across both fields of both events", ({ query, readAs }) => {
    const result = find(query, pair);
    expect(result.hits.map((hit) => hit.key)).toEqual(["a", "b"]);
    expect(result.hits.map((hit) => hit.startMinute)).toEqual([540, 600]);
    expect(result.unplaced).toBe(0);
    expect(result.readAs).toBe(readAs);
    const alone = [...find(query, [pair[0]!]).hits, ...find(query, [pair[1]!]).hits];
    expect(result.hits).toEqual(alone);
  });

  it("an exact prefix in a later field wins over an earlier correction", () => {
    const item: Item = { id: "a", start: at(9), end: at(9), text: ["Review", "Reveiwed"] };
    const result = find("reveiw", [item]);
    expect(result.hits.map((hit) => hit.key)).toEqual(["a"]);
    expect(result.readAs).toBe("");
  });
});
