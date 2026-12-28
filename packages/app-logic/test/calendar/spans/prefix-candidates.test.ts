import { describe, expect, it, vi } from "vitest";
import { intlZones, type EventTime } from "@ohmail/cal-core";
import { searchEvents } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
const at: EventTime = { kind: "instant", epochMs: Date.UTC(2026, 10, 20, 9) };

interface Item {
  readonly id: string;
  readonly start: EventTime;
  readonly end: EventTime;
  readonly text: readonly (string | null)[];
}

const item = (id: string): Item => ({ id, start: at, end: at, text: [id] });

const find = (query: string, items: readonly Item[]) =>
  searchEvents({
    query,
    items,
    keyOf: (x) => x.id,
    textOf: (x) => x.text,
    today: "2026-11-20",
    zone: "UTC",
    zones,
  });

describe("impossible prefix spellings are skipped while typing", () => {
  it("never slices a word whose opening letters cannot meet the typed ones", () => {
    const proto = String.prototype;
    const real = proto.slice;
    let sliced = 0;
    const spy = vi.spyOn(proto, "slice").mockImplementation(function (
      this: string,
      start?: number,
      end?: number,
    ) {
      if (String(this) === "conference" && start === 0 && (end === 3 || end === 4 || end === 5)) sliced++;
      return real.call(this, start, end);
    });
    let result: ReturnType<typeof find>;
    try {
      result = find("budg", [item("Conference")]);
    } finally {
      spy.mockRestore();
    }
    expect(sliced).toBe(0);
    expect(result).toEqual({ any: true, hits: [], readAs: "", unplaced: 0 });
  });

  it("keeps every word one edit away from the typed prefix and drops the far one", () => {
    const titles = ["xudg", "udg", "abudg", "bdug", "b𐐀dg", "Conference", "budget"];
    const items = titles.map(item);
    const result = find("budg", items);
    expect(result.any).toBe(true);
    expect(result.readAs).toBe("");
    expect(result.unplaced).toBe(0);
    expect(result.hits.map((h) => h.key)).toEqual(["xudg", "udg", "abudg", "bdug", "b𐐀dg", "budget"]);
    expect(result.hits.map((h) => h.item)).toEqual(items.filter((x) => x.id !== "Conference"));
    expect(result.hits.map((h) => h.day)).toEqual(Array(6).fill("2026-11-20"));
    expect(result.hits.map((h) => [h.startMinute, h.endMinute])).toEqual(Array(6).fill([540, 540]));
  });
});
