import { describe, expect, it } from "vitest";
import { previewWords } from "../../src/mail/Lists/preview-words.js";

describe("previewWords keeps a grouped card mask", () => {
  it("keeps asterisk groups that hide card digits when a digit follows one space", () => {
    expect(previewWords("Card **** **** **** 1234 approved")).toBe("Card **** **** **** 1234 approved");
  });

  it("keeps bullets that hide card digits when a narrow space and a digit follow the mask", () => {
    expect(previewWords("Karte ••••••\u202f9876")).toBe("Karte •••••• 9876");
  });

  it("still drops a separator row when a line break stands before the digits", () => {
    expect(previewWords("*****\n1234 items")).toBe("1234 items");
  });

  it("still drops a row before a number that is no card's last four", () => {
    expect(previewWords("***** 50% off today")).toBe("50% off today");
    expect(previewWords("••••• 12000 readers")).toBe("12000 readers");
  });
});
