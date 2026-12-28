import { describe, expect, it } from "vitest";
import { intlZones, plainDate } from "@ohmail/cal-core";
import { searchEvents } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
/** A discretionary line break inside a word, built by code. */
const zeroWidthSpace = String.fromCharCode(0x200b);

function find(query: string, title: string) {
  const when = plainDate(2026, 12, 27);
  return searchEvents({
    query,
    items: [{ start: when, end: when, title }],
    keyOf: () => "one",
    textOf: (item) => [item.title],
    today: "2026-12-27",
    zone: "UTC",
    zones,
  });
}

describe("a zero width space inside a word", () => {
  it("finds the whole word across the break from a plain query", () => {
    const r = find("Konferenz", `Konfe${zeroWidthSpace}renz`);
    expect(r.hits.map((h) => h.key)).toEqual(["one"]);
    expect(r.readAs).toBe("");
  });
  it("keeps the suffix match the split words give", () => {
    const r = find("renz", `Konfe${zeroWidthSpace}renz`);
    expect(r.hits.map((h) => h.key)).toEqual(["one"]);
    expect(r.readAs).toBe("");
  });
});
