import { describe, expect, it } from "vitest";
import { distanceOf } from "../../src/search/folder-word.js";
import { searchForms } from "../../src/text/search-forms.js";

/**
 * THE DOTTED CAPITAL I: a folder word or a tag typed with the capital İ (a dotted i) sits close to the word typed in
 * plain lowercase, while the typed text itself keeps its exact form so exact matches still win.
 */
describe("a folder word with the dotted capital i folded to plain i", () => {
  it("ranks the folded spelling close to the word typed", () => {
    expect(distanceOf("\u0130stanbul", "istanbul")).toBe(4.25);
    expect(searchForms("\u0130zmir").folded).toContain(searchForms("izmi").folded);
  });

  it("keeps the plain spelling and the typed form itself ahead of the fold", () => {
    expect(distanceOf("Istanbul", "istanbul")).toBe(1);
    expect(searchForms("\u0130stanbul").nfc).toBe("i\u0307stanbul");
  });
});
