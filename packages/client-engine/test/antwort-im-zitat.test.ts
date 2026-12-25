import { describe, expect, it } from "vitest";

import { quotedHistoryOfText } from "../src/quoted-history.js";

/** A dated attribution with a quoted run below: the history the reader may fold. */
const letter = (lead: string) => [lead, "", "On 12 May 2025 Alex wrote:", "> Which day?", "> Friday.", "> Thanks."];

describe("quoted history: a single German answer stays visible", () => {
  it("keeps the letter open when the lead says one answer is below", () => {
    expect(quotedHistoryOfText(letter("Meine Antwort unten"))).toBeNull();
  });

  it("keeps the letter open when the lead says the answers are below", () => {
    expect(quotedHistoryOfText(letter("Meine Antworten unten"))).toBeNull();
  });

  it("folds the letter when the lead names no answers", () => {
    expect(quotedHistoryOfText(letter("Thanks"))).toEqual({ at: "trailing", start: 2, end: 6 });
  });
});