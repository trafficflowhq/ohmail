import { describe, expect, it } from "vitest";
import { intlZones, plainDate } from "@ohmail/cal-core";
import { searchEvents } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
/** The word joiner and its legacy zero-width no-break space, built by code. */
const wordJoiner = String.fromCharCode(0x2060);
const legacyJoiner = String.fromCharCode(0xfeff);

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

describe("a word joiner inside a word", () => {
  const joined = [
    { name: "word joiner", joiner: wordJoiner },
    { name: "legacy zero-width no-break space", joiner: legacyJoiner },
  ];
  for (const { name, joiner } of joined) {
    it(`finds a title split by the ${name} from a plain query`, () => {
      const r = find("Konferenz", `Konfe${joiner}renz`);
      expect(r.hits.map((h) => h.key)).toEqual(["one"]);
      expect(r.readAs).toBe("");
    });
    it(`finds the plain spelling from a query carrying the ${name}`, () => {
      const r = find(`Konfe${joiner}renz`, "Konferenz");
      expect(r.hits.map((h) => h.key)).toEqual(["one"]);
      expect(r.readAs).toBe("");
    });
  }
  it("keeps a suffix hit past a visible hyphen", () => {
    const r = find("renz", "Konfe-renz");
    expect(r.hits.map((h) => h.key)).toEqual(["one"]);
  });
});
