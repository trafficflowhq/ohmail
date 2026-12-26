import { describe, expect, it } from "vitest";
import { intlZones, wall, zoned, type EventTime } from "@ohmail/cal-core";
import { searchEvents } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
const ZONE = "Europe/Zurich";
const at = (h: number): EventTime => zoned(wall(2026, 11, 20, h, 0), ZONE);
const ev = (id: string, title: string) => ({ id, start: at(10), end: at(10), text: [title] });
const find = (q: string, items: ReturnType<typeof ev>[]) =>
  searchEvents({
    query: q,
    items,
    keyOf: (x) => x.id,
    textOf: (x) => x.text,
    today: "2026-11-16",
    zone: ZONE,
    zones,
  });

describe("whole letters count when correcting", () => {
  it("a three-letter typo against an unrelated word finds nothing", () => {
    const r = find("𠮷田会", [ev("mt", "𠮷田山")]);
    expect(r.hits).toEqual([]);
  });
  it("a four-letter query with one dropped letter is found and read as typed", () => {
    const r = find("東京𠮷田", [ev("td", "東京田")]);
    expect(r.hits.map((h) => h.key)).toEqual(["td"]);
    expect(r.readAs).toBe("東京田");
  });
  it("a shorter query with a supplementary letter still matches an exact prefix", () => {
    const r = find("𠮷田", [ev("mt", "𠮷田会")]);
    expect(r.hits.map((h) => h.key)).toEqual(["mt"]);
    expect(r.readAs).toBe("");
  });
});
