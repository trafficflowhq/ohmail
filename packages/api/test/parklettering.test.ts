import { describe, expect, it } from "vitest";
import { placeRowsOf } from "@trafficflow/api/calendar";
import { collection, feature } from "./_place-box.js";

/**
 * A paired postcode typed without its space: the person writes the two blocks as one word
 * ("sw1a2aa"); the row still lifts to the front. A part of it, or a letter glued to a block,
 * changes nothing.
 */
describe("(1) a paired postcode typed without its space", () => {
  const answer = collection(
    feature({ type: "street", name: "Park Road", city: "London", countrycode: "gb", postcode: `N${1} 1AA` }, 0, 50),
    feature({ type: "street", name: "Park Road", city: "London", countrycode: "gb", postcode: `SW${1}A 2AA` }, 1, 50),
  );
  const [first, second] = placeRowsOf(answer, 2);

  it("lifts the row when the pair is typed without its space, and the spaced form still works", () => {
    expect(placeRowsOf(answer, 1, "park road sw1a2aa")).toEqual([second]);
    expect(placeRowsOf(answer, 1, "sw1a 2aa")).toEqual([second]);
  });

  it("leaves a part and letters glued to a block to the geocoder's order", () => {
    for (const typed of ["sw1a", "xsw1a2aa", "sw1a2aab"]) {
      expect(placeRowsOf(answer, 1, typed), typed).toEqual([first]);
    }
  });
});