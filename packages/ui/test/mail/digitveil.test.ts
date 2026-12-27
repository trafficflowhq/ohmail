import { describe, expect, it } from "vitest";
import { previewWords } from "../../src/mail/Lists/preview-words.js";

describe("previewWords keeps a card mask beside localized digits", () => {
  it("keeps a bullet mask before Arabic-Indic digits", () => {
    expect(previewWords("Card •••••١٢٣٤")).toBe("Card •••••١٢٣٤");
  });

  it("keeps asterisk groups before fullwidth digits", () => {
    expect(previewWords("Card **** **** １２３４")).toBe("Card **** **** １２３４");
  });

  it("keeps a bullet mask before spaced mathematical digits", () => {
    expect(previewWords("Card ••••• 𝟙𝟚𝟛𝟜")).toBe("Card ••••• 𝟙𝟚𝟛𝟜");
  });

  it("still drops the mask before five spaced mathematical digits", () => {
    expect(previewWords("••••• 𝟙𝟚𝟛𝟜𝟝 readers")).toBe("𝟙𝟚𝟛𝟜𝟝 readers");
  });

  it("still drops a separator row before a percent sign", () => {
    expect(previewWords("***** 50% off")).toBe("50% off");
  });
});
