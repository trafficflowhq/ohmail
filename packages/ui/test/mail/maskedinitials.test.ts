import { describe, expect, it } from "vitest";
import { previewWords } from "../../src/mail/Lists/preview-words.js";

describe("previewWords keeps masked names legible", () => {
  it("keeps an asterisk mask between two initials in a preview", () => {
    expect(previewWords("Member J******n approved")).toBe("Member J******n approved");
  });

  it("keeps a bullet mask between two initials in a preview", () => {
    expect(previewWords("Name M•••••r")).toBe("Name M•••••r");
  });

  it("still drops a separator row that stands before a word", () => {
    expect(previewWords("***** Invoice")).toBe("Invoice");
  });
});
