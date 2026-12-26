import { describe, expect, it, vi } from "vitest";
import { intlZones, type EventTime } from "@ohmail/cal-core";
import { searchEvents } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
const fields = ["Café review", "Room", "Café review", null];
const at = (hour: number): EventTime => ({ kind: "instant", epochMs: Date.UTC(2026, 10, 20, hour) });
const find = (query: string, items: readonly { id: string; text: (string | null)[] }[]) =>
  searchEvents({
    query,
    items,
    keyOf: (item) => item.id,
    textOf: (item) => item.text,
    today: "2026-11-20",
    zone: "UTC",
    zones,
  });

describe("each field text is folded once per keystroke", () => {
  const a = { id: "a", start: at(9), end: at(9), text: fields };
  const b = { id: "b", start: at(10), end: at(10), text: fields };
  it("folds the same field text once, not once per event", () => {
    const proto = String.prototype;
    const real = proto.normalize;
    let calls = 0;
    const spy = vi.spyOn(proto, "normalize").mockImplementation(function (this: string, ...args) {
      calls++;
      return real.call(this, ...args);
    });
    let result: ReturnType<typeof find>;
    try {
      result = find("cafe", [a, b]);
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBe(3);
    expect(result.hits.map((hit) => hit.key)).toEqual(["a", "b"]);
    expect(result.readAs).toBe("");
    expect(result.unplaced).toBe(0);
  });
  it("reads a one-slip misspelling in the event that still holds the word", () => {
    const other = { id: "b", start: at(10), end: at(10), text: ["Other"] };
    const r = find("reveiw", [a, other]);
    expect(r.hits.map((hit) => hit.key)).toEqual(["a"]);
    expect(r.readAs).toBe("review");
    expect(r.hits[0]!.startMinute).toBe(540);
  });
});
