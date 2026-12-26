import { describe, expect, it } from "vitest";
import { previewWords } from "../../src/mail/Lists/preview-words.js";

describe("previewWords keeps a mask before card digits", () => {
  it("keeps asterisks that hide card digits when a digit follows the mask", () => {
    expect(previewWords("Card ************1234 approved")).toBe("Card ************1234 approved");
  });

  it("keeps bullets that hide card digits when a digit follows the mask", () => {
    expect(previewWords("Karte ••••••9876")).toBe("Karte ••••••9876");
  });

  it("still drops a separator row of plain asterisks before real words", () => {
    expect(previewWords("***** Invoice")).toBe("Invoice");
  });
});
