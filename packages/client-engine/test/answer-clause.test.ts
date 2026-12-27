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

describe("announced French and Spanish answers stay visible inside quoted mail", () => {
  it("announces and folds nothing for a whole French location word", () => {
    expect(quotedHistoryOfText(lines("Mes réponses à la fin"))).toBeNull();
  });

  it("announces and folds nothing for a Spanish answer below", () => {
    expect(quotedHistoryOfText(lines("Respondí abajo"))).toBeNull();
  });

  it("announces when the accented answer uses a combining mark", () => {
    expect(quotedHistoryOfText(lines("Mes re\u0301ponses ci-dessous"))).toBeNull();
  });

  it("keeps the quote range when the location word only prefixes a longer one", () => {
    expect(quotedHistoryOfText(lines("Mes réponses à la finance"))).toEqual({
      at: "trailing",
      start: 2,
      end: 6,
    });
  });
});