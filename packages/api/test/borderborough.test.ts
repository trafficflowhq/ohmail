import { describe, expect, it } from "vitest";
import { placeRowsOf } from "@trafficflow/api/calendar";
import { collection, feature } from "./_place-box.js";

/**
 * A town of the words typed at the cut, with its street names ahead: the exact home town replaces
 * the last row of the cut even when a foreign twin stands ahead of it in the answer.
 */

const CITIES = ["Bonn", "Köln", "Berlin", "Mainz", "Kiel", "Essen"];

/** A German street in one of the cities above. */
function street(city: string): unknown {
  return feature({ type: "street", street: "Laufenburger Straße", city, countrycode: "DE" }, 8, 47);
}

/** A town that carries only its name and a country: no city, no district, no postcode. */
function town(countrycode: string): unknown {
  return feature({ name: "Laufenburg", countrycode, osm_key: "place", osm_value: "town", type: "city" }, 8, 47);
}

function streets(): unknown[] {
  return CITIES.map(street);
}

describe("the exact home town at the cut among its street names", () => {
  it("keeps the German town when the German streets fill the cut and a Swiss twin stands ahead", () => {
    const answer = collection(...streets(), town("CH"), town("DE"));
    const wide = placeRowsOf(answer, 8, "Laufenburg", "DE");
    const cut = placeRowsOf(answer, 6, "Laufenburg", "DE");
    // The five streets ahead of the towns stay, row for row, and the last row is the German town.
    expect(cut.slice(0, 5)).toEqual(wide.slice(0, 5));
    expect(cut[5]).toEqual(wide[6]);
    expect(cut.map((r) => r.country)).toEqual(["DE", "DE", "DE", "DE", "DE", "DE"]);
  });

  it("keeps the German town when it stands alone after its streets", () => {
    const answer = collection(...streets(), town("DE"));
    const wide = placeRowsOf(answer, 8, "Laufenburg", "DE");
    const cut = placeRowsOf(answer, 6, "Laufenburg", "DE");
    expect(cut.slice(0, 5)).toEqual(wide.slice(0, 5));
    expect(cut[5]).toEqual(wide[6]);
  });

  it("keeps the Swiss town, unchanged from the unfiltered answer, when no German town follows", () => {
    const answer = collection(...streets(), town("CH"));
    const wide = placeRowsOf(answer, 8, "Laufenburg", "DE");
    const cut = placeRowsOf(answer, 6, "Laufenburg", "DE");
    expect(cut.slice(0, 5)).toEqual(wide.slice(0, 5));
    expect(cut[5]).toEqual(wide[6]);
    expect(cut[5].country).toBe("CH");
  });
});