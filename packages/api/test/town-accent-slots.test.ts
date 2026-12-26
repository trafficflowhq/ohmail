import { describe, expect, it } from "vitest";
import { placeRowsOf } from "../src/calendar/place-rows.js";

/** One town name as written two ways by a geocoder: the accent as one unit, and as e plus a mark. */
const ACCENT_ONE = "Café";
const ACCENT_MARK = "Cafe\u0301";

function feature(index: number, name: string, countrycode: string) {
  return { properties: { type: "city", countrycode, name }, geometry: { coordinates: [index, 47] } };
}

describe("a town of one name in two accent encodings stays one row", () => {
  it("keeps the first spelling and lets the next town through", () => {
    const rows = placeRowsOf(
      { features: [feature(0, ACCENT_MARK, "ch"), feature(1, ACCENT_ONE, "ch"), feature(2, "Park", "ch")] },
      2,
    );
    expect(rows.map((r) => r.first)).toEqual([ACCENT_MARK, "Park"]);
    expect(rows.map((r) => r.lon)).toEqual([0, 2]);
  });
});

describe("the same name in one or two countries", () => {
  it("keeps one row per country, in the geocoder's order, at every limit", () => {
    const features = [
      feature(0, ACCENT_ONE, "ch"),
      feature(1, "Cafe", "ch"),
      feature(2, ACCENT_ONE, "fr"),
    ];
    const full = placeRowsOf({ features }, 3);
    expect(full).toHaveLength(3);
    for (const row of full) {
      expect(row.kind).toBe("town");
      expect(row.second).toBe("");
      expect(row.country).toMatch(/^[A-Z]{2}$/);
      expect(row.lat).toBe(47);
    }
    for (const limit of [1, 2, 3]) {
      expect(placeRowsOf({ features }, limit)).toEqual(full.slice(0, limit));
    }
  });
});