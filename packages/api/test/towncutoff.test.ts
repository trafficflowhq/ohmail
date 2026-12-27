import { describe, expect, it } from "vitest";
import { placeRowsOf } from "@trafficflow/api/calendar";
import { collection, feature } from "./_place-box.js";

/**
 * The cut keeps the person's own country's rows, but a town of the very words typed, named by its own
 * name rather than by a city field, must not be lost when the person's own rows fill the cut.
 */

/** A type city that carries only its name and a country: no city, no district, no postcode. */
function town(name: string, countrycode: string, lon: number, lat: number): unknown {
  return feature({ name, countrycode, osm_key: "place", osm_value: "town", type: "city" }, lon, lat);
}

describe("an exact town at the cut", () => {
  it("keeps every town when the limit allows, and the person's own alone at the cut when no typed town row stands ahead", () => {
    const twins = collection(town("Laufenburg", "CH", 8.31, 47.56), town("Laufenburg", "DE", 8.06, 47.56));
    const countries = (limit: number) => placeRowsOf(twins, limit, "laufenburg", "DE").map((r) => r.country);
    // Both fit: the person's own country's row stands before the other, in the geocoder's order within each.
    expect(countries(8)).toEqual(["DE", "CH"]);
    // At the cut the person's own rows fill it, so the one of that same name is kept.
    expect(countries(1)).toEqual(["DE"]);
  });

  it("keeps the row that names the whole typed phrase when the person's own single row fills the cut", () => {
    const answer = collection(town("Bonn", "DE", 0, 45), town("St. Gallen", "CH", 1, 45));
    // The person's own town stands before the one of the whole phrase typed, as the answer had it.
    expect(placeRowsOf(answer, 1, "st gallen", "DE").map((r) => r.first)).toEqual(["St. Gallen"]);
    // One word of the phrase: no whole name typed, the answer stays as it was.
    expect(placeRowsOf(answer, 1, "gallen", "DE").map((r) => r.first)).toEqual(["Bonn"]);
    // The cut does not bite: both rows, in the geocoder's order.
    expect(placeRowsOf(answer, 2, "st gallen", "DE").map((r) => r.first)).toEqual(["Bonn", "St. Gallen"]);
  });
});