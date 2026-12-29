import { describe, expect, it } from "vitest";
import { previewWords } from "../../src/mail/Lists/preview-words.js";

describe("previewWords keeps a masked recipient address", () => {
  it("leaves a masked recipient attached to its domain unchanged", () => {
    expect(previewWords("Payment sent to ********@example.org")).toBe("Payment sent to ********@example.org");
    expect(previewWords("Überweisung an ******@beispiel.de")).toBe("Überweisung an ******@beispiel.de");
  });

  it("still drops a separator row before a plain word", () => {
    expect(previewWords("***** Invoice")).toBe("Invoice");
  });
});
