import { describe, expect, it } from "vitest";
import { distanceOf } from "../../src/search/folder-word.js";

/**
 * THE SHARP S WRITTEN AS DOUBLE S: a folder word that spells its ß as ss sits close to the word typed, and a name
 * spelled exactly as typed still wins over one only folded away.
 */
describe("a folder word with the sharp s folded to double s", () => {
  it("ranks the folded spelling close to the word typed", () => {
    expect(distanceOf("Straße", "strasse")).toBe(4.25);
    /* the final sigma where the typed word has the plain one: the fold calls them the same */
    expect(distanceOf("\u03B4\u03BF\u03C2", "\u03B4\u03BF\u03C3")).toBe(4.25);
    expect(distanceOf("Straße Nord", "strassenord")).toBe(4.5);
  });

  it("keeps the plain spelling of the typed word ahead of the folded one", () => {
    expect(distanceOf("Strasse", "strasse")).toBe(1);
    expect(distanceOf("Strasse", "strasse")).toBeLessThan(distanceOf("Straße", "strasse"));
  });
});
