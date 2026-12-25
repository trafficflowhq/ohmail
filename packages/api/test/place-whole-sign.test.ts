import { describe, expect, it } from "vitest";
import { placeRowsOf } from "../src/calendar/place-rows.js";

/** One character outside the plane: two units in a string, so a cut can leave half of it. */
const SMILE = "\u{1f600}";

function oneRow(properties: Record<string, unknown>, coordinates: readonly [number, number] = [8, 47]) {
  return placeRowsOf({ features: [{ properties: { type: "city", ...properties }, geometry: { coordinates } }] }, 1);
}

describe("a place row's value keeps whole characters at the cut", () => {
  it("leaves no half character when the value reaches the bound", () => {
    const rows = oneRow({ name: "x".repeat(119) + SMILE, state: "y".repeat(119) + SMILE, countrycode: "ch" });
    expect(rows).toHaveLength(1);
    expect(rows[0].first).toBe("x".repeat(119));
    expect(rows[0].second).toBe("y".repeat(119));
  });

  it("drops the character after the bound instead of cutting a pair in half", () => {
    const rows = oneRow({ name: "x".repeat(118) + SMILE + "z", state: "", countrycode: "ch" });
    expect(rows).toHaveLength(1);
    expect(rows[0].first).toBe("x".repeat(118) + SMILE);
  });

  it("still cuts plain text at the bound", () => {
    const rows = oneRow({ name: `   ${"x".repeat(121)}   `, state: "", countrycode: "ch" });
    expect(rows).toHaveLength(1);
    expect(rows[0].first).toBe("x".repeat(120));
    expect(rows[0].country).toBe("CH");
  });

  it("keeps leaving out a feature that is no place on the globe", () => {
    const rows = placeRowsOf(
      { features: [{ properties: { type: "city", name: "x".repeat(119) + SMILE }, geometry: { coordinates: [8, 91] } }] },
      1,
    );
    expect(rows).toEqual([]);
  });
});