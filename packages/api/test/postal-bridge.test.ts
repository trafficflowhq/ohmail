import { describe, expect, it } from "vitest";
import { placeRowsOf } from "@trafficflow/api/calendar";
import { collection, feature } from "./_place-box.js";

/**
 * A paired postcode written with a hyphen: typed whole as it was written, the pair bridges the
 * hyphen and lifts its own row; a code typed into another town's blocks, and the bare street,
 * leave the geocoder's order as it is.
 */
describe("(1) a hyphen-paired postcode bridges", () => {
  const answer = collection(
    feature({ type: "street", name: "Park", city: "Kraków", countrycode: "pl", postcode: "30-001" }, 0, 50),
    feature({ type: "street", name: "Park", city: "Warszawa", countrycode: "pl", postcode: "00-001" }, 1, 50),
  );
  const [first, second] = placeRowsOf(answer, 2);

  it("lifts the row whose whole hyphenated postcode was typed, still printed with the hyphen", () => {
    expect(placeRowsOf(answer, 2)).toEqual([first, second]);
    expect(placeRowsOf(answer, 1, "Park 00-001")).toEqual([second]);
    expect(second.first).toBe("Park");
    expect(second.second).toBe("00-001 Warszawa");
  });

  it("leaves the first row for a bare street, a part of a pair and the town alone", () => {
    for (const typed of ["Park", "Park 001", "Park 001-00"]) {
      expect(placeRowsOf(answer, 1, typed), typed).toEqual([first]);
    }
    expect(placeRowsOf(answer, 1, "Warszawa")).toEqual([second]);
  });
});