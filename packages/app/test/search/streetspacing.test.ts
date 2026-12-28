import { describe, expect, it } from "vitest";
import { distanceOf } from "../../src/search/folder-word.js";

/**
 * WHEN DOUBLE S STANDS FOR SHARP S, THE GAPS STILL COUNT: the folded spelling hides how the words were spaced, so a
 * folder whose spaces match what was typed must still beat one whose gaps differ.
 */
describe("the typed spaces count when double s stands for sharp s", () => {
  it("ranks a gap mismatch behind a matching one in the folded tier", () => {
    /* two ordinary spaces where one was typed */
    expect(distanceOf("Straße  Nord", "strasse nord")).toBe(4.5);
    /* a no-break gap where an ordinary space was typed */
    expect(distanceOf("Straße\u00a0Nord", "strasse nord")).toBe(4.75);
  });

  it("keeps a single ordinary space at the folded base score", () => {
    expect(distanceOf("Straße Nord", "strasse nord")).toBe(4.25);
  });
});
