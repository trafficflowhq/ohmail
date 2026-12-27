import { describe, expect, it } from "vitest";
import { intlZones, plainDate } from "@ohmail/cal-core";
import { searchEvents } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
const oslo = {
  id: "oslo",
  start: plainDate(2026, 12, 27),
  end: plainDate(2026, 12, 27),
  text: ["Όσλο"],
};
const find = (q: string) =>
  searchEvents({
    query: q,
    items: [oslo],
    keyOf: (x) => x.id,
    textOf: (x) => x.text,
    today: "2026-12-27",
    zone: "UTC",
    zones,
  });

describe("Greek meeting names typed by prefix", () => {
  it("final sigma is read as the letter sigma everywhere", () => {
    for (const q of ["ΟΣ", "οσ", "οΣ", "ος"]) {
      const r = find(q);
      expect(r.hits.map((h) => h.key)).toEqual(["oslo"]);
      expect(r.readAs).toBe("");
    }
  });
  it("two letters match as a prefix, three do not reach the name", () => {
    const table = [
      ["ΟΣ", ["oslo"]],
      ["οσ", ["oslo"]],
      ["ΟΤ", []],
    ] as const;
    for (const [q, keys] of table) {
      expect(find(q).hits.map((h) => h.key)).toEqual(keys);
    }
  });
});
