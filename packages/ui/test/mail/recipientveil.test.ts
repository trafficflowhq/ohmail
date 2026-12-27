import { describe, expect, it } from "vitest";
import { previewWords } from "../../src/mail/Lists/preview-words.js";

describe("previewWords keeps a masked mailbox together", () => {
  it("keeps an asterisk mask before the at sign in a preview", () => {
    expect(previewWords("Send to J******@example.invalid")).toBe("Send to J******@example.invalid");
  });

  it("keeps a bullet mask before the at sign in a preview", () => {
    expect(previewWords("Kontakt M•••••@example.invalid")).toBe("Kontakt M•••••@example.invalid");
  });

  it("still drops a separator row that stands before a word", () => {
    expect(previewWords("***** Invoice")).toBe("Invoice");
  });
});
