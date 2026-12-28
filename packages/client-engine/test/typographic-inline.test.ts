import { describe, expect, it } from "vitest";
import { quotedHistoryOfText } from "../src/quoted-history.js";

/** One lead over an empty line, an attribution and three quote lines. */
const lines = (lead: string): string[] => [
  lead,
  "",
  "On 12 May 2025 Support wrote:",
  "> Which day?",
  "> Friday.",
  "> Thanks.",
];

describe("announced inline answers stay visible with typographic hyphens", () => {
  it("announces and folds nothing for a non-breaking hyphen in an English answer", () => {
    expect(quotedHistoryOfText(lines("My answers are in\u2011line"))).toBeNull();
  });

  it("announces and folds nothing for a non-breaking hyphen in a French answer", () => {
    expect(quotedHistoryOfText(lines("Mes réponses ci\u2011dessous"))).toBeNull();
  });

  it("keeps the quote range when the lead is an ordinary sentence", () => {
    expect(quotedHistoryOfText(lines("Any comments? The draft is below."))).toEqual({
      at: "trailing",
      start: 2,
      end: 6,
    });
  });
});