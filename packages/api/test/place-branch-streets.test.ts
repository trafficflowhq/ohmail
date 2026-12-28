import { describe, expect, it } from "vitest";
import { placeRowsOf } from "@trafficflow/api/calendar";

/**
 * Two branches of one café in one town: with the first branch repeated the rows stay two — each
 * names its own street in the second line, so the fold does not join them into one.
 */

/** One feature at the same point in Bern, its properties given per case. */
function featureOf(properties: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "Feature",
    properties: { city: "Bern", ...properties },
    geometry: { type: "Point", coordinates: [8, 47] },
  };
}

describe("(1) two branches of one name", () => {
  it("keeps every street as its own row, with a repeated feature folded into one", () => {
    const rows = placeRowsOf(
      { features: [
        featureOf({ name: "Park Café", type: "other", street: "Marktgasse" }),
        featureOf({ name: "Park Café", type: "other", street: "Postgasse" }),
        featureOf({ name: "Park Café", type: "other", street: "Marktgasse" }),
      ] },
      5,
    );
    expect(rows).toEqual([
      { kind: "other", first: "Park Café", second: "Marktgasse, Bern", country: null, lat: 47, lon: 8 },
      { kind: "other", first: "Park Café", second: "Postgasse, Bern", country: null, lat: 47, lon: 8 },
    ]);
  });

  it("leaves a feature without a street at the name and the town", () => {
    const rows = placeRowsOf({ features: [featureOf({ name: "Park Café", type: "other" })] }, 5);
    expect(rows).toEqual([
      { kind: "other", first: "Park Café", second: "Bern", country: null, lat: 47, lon: 8 },
    ]);
  });

  it("leaves a street with no name at the street and the town", () => {
    const rows = placeRowsOf({ features: [featureOf({ name: "", type: "other", street: "A" })] }, 5);
    expect(rows).toEqual([
      { kind: "other", first: "A", second: "Bern", country: null, lat: 47, lon: 8 },
    ]);
  });

  it("leaves a street with a number a venue at the name and the address", () => {
    const rows = placeRowsOf({ features: [featureOf({ name: "Park Café", street: "A", housenumber: "1" })] }, 5);
    expect(rows).toEqual([
      { kind: "venue", first: "Park Café", second: "A 1, Bern", country: null, lat: 47, lon: 8 },
    ]);
  });

  it("leaves a row of kind street at the name and the town", () => {
    const rows = placeRowsOf({ features: [featureOf({ name: "Park Café", type: "street", street: "B" })] }, 5);
    expect(rows).toEqual([
      { kind: "street", first: "Park Café", second: "Bern", country: null, lat: 47, lon: 8 },
    ]);
  });
});