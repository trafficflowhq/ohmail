import { describe, expect, it } from "vitest";
import { placeRowsOf } from "@trafficflow/api/calendar";
import { collection, feature } from "./_place-box.js";

/**
 * A paired postcode typed whole: when the person types both blocks of a postcode exactly as
 * written, that row is lifted to the front; a part of it, or a misspelling of it, changes nothing.
 */
describe("(1) a paired postcode lifts its own row", () => {
  const answer = collection(
    feature({ type: "street", name: "Park Road", city: "London", countrycode: "gb", postcode: `N${1} 1AA` }, 0, 50),
    feature({ type: "street", name: "Park Road", city: "London", countrycode: "gb", postcode: `SW${1}A 2AA` }, 1, 50),
  );
  const [first, second] = placeRowsOf(answer, 2);

  it("lifts the row of the postcode typed whole, first alone and then the pair reversed at a wider cut", () => {
    expect(placeRowsOf(answer, 1, "park road sw1a 2aa")).toEqual([second]);
    expect(placeRowsOf(answer, 2, "park road sw1a 2aa")).toEqual([second, first]);
    // The other half of the pair typed whole lifts its own row.
    expect(placeRowsOf(answer, 1, "park road n1 1aa")).toEqual([first]);
  });

  it("leaves a part, a misspelling, the bare street and the town to the geocoder's order", () => {
    for (const typed of [
      "park road sw1a", // one block of the pair only
      "park road 2aa", // the other block only
      "park road xsw1a 2aa", // a letter glued to the first block
      "park road sw1a 2aab", // a letter glued to the second block
      "park road", // no postcode at all
      "london", // the town alone
    ]) {
      expect(placeRowsOf(answer, 1, typed), typed).toEqual([first]);
    }
  });
});