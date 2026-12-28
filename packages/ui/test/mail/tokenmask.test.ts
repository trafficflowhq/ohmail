import { describe, expect, it } from "vitest";
import { previewWords } from "../../src/mail/Lists/preview-words.js";

describe("previewWords keeps a masked booking reference and name", () => {
  it("keeps an asterisk mask that follows a number", () => {
    expect(previewWords("Booking AB12******CD")).toBe("Booking AB12******CD");
  });

  it("keeps a bullet mask that follows a letter before a word", () => {
    expect(previewWords("Member M•••••• confirmed")).toBe("Member M•••••• confirmed");
  });

  it("still drops a separator row that stands before a word", () => {
    expect(previewWords("***** Invoice")).toBe("Invoice");
  });
});
