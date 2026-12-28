import { describe, expect, it } from "vitest";
import { previewWords } from "../../src/mail/Lists/preview-words.js";

describe("previewWords keeps a mask glued to a token", () => {
  it("keeps leading bullet and asterisk masks that sit against a token", () => {
    expect(previewWords("Reference •••••AB12 ready")).toBe("Reference •••••AB12 ready");
    expect(previewWords("Booking ******ZX")).toBe("Booking ******ZX");
  });

  it("still drops a leading mask that stands before a space", () => {
    expect(previewWords("***** Invoice")).toBe("Invoice");
  });
});
