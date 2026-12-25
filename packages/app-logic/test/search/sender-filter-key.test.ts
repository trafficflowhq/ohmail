import { describe, expect, it } from "vitest";
import { pressOf, type Filter } from "../../src/search/facets.js";

/**
 * Reopening search restores the stored spelling of a sender while the menu can show a display spelling.
 * Pressing the same sender again must release the pressed filter, and a different sender under the
 * same label must replace it — so the sender group compares the store's raw key, case-insensitively,
 * the way matchesFacet does.
 */
describe("pressOf with the sender group", () => {
  const stored: Filter = { group: "from", label: "Stored", raw: "desk" };
  const shown: Filter = { group: "from", label: "Shown", raw: "DESK" };

  it("releases the pressed filter when only the spelling of the label differs", () => {
    expect(pressOf([stored], shown, false)).toEqual([]);
  });

  it("presses the new one when the same label carries a different address", () => {
    const east: Filter = { group: "from", label: "Desk", raw: "east" };
    const west: Filter = { group: "from", label: "Desk", raw: "west" };
    expect(pressOf([east], west, false)).toEqual([west]);
  });

  it("still clears when the labels match and no address is known", () => {
    const one: Filter = { group: "from", label: "Desk" };
    const two: Filter = { group: "from", label: "Desk" };
    expect(pressOf([one], two, false)).toEqual([]);
  });

  it("keeps a separate refine filter when the sender clears with apart true", () => {
    const refine: Filter = { group: "refine", label: "With files" };
    expect(pressOf([stored, refine], shown, true)).toEqual([refine]);
  });
});
