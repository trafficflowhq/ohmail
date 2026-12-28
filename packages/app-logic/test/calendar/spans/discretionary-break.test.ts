import { describe, expect, it } from "vitest";
import { intlZones, plainDate } from "@ohmail/cal-core";
import { searchEvents } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
/** The soft hyphen, built by code so no invisible character sits in this file. */
const softHyphen = String.fromCharCode(0xad);
const broken = `Konfe${softHyphen}renz`;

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

describe("a discretionary hyphen", () => {
  it("finds a title whose word carries a soft hyphen", () => {
    const r = find("Konferenz", broken);
    expect(r.hits.map((h) => h.key)).toEqual(["one"]);
    expect(r.readAs).toBe("");
  });
  it("finds the plain spelling from a query with a soft hyphen", () => {
    const r = find(broken, "Konferenz");
    expect(r.hits.map((h) => h.key)).toEqual(["one"]);
    expect(r.readAs).toBe("");
  });
  it("keeps a visible hyphen a word boundary", () => {
    const r = find("renz", "Konfe-renz");
    expect(r.hits.map((h) => h.key)).toEqual(["one"]);
  });
});
