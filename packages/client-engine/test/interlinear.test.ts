import { describe, expect, it } from "vitest";
import { quotedHistoryOfText } from "../src/quoted-history.js";

/** The trailing hop every letter carries below its introduction. */
const suffix = ["", "On 12 May 2025 Support wrote:", "> Which day?", "> Friday.", "> Thanks."];

describe("an introduction wrapped over two lines still says where the answers are", () => {
  it("reads a wrapped German announcement as keeping the answers visible", () => {
    const lines = ["Meine Antworten stehen im", "Text.", ...suffix];
    expect(quotedHistoryOfText(lines)).toBeNull();
  });

  it("reads a wrapped English announcement as keeping the answers visible", () => {
    const lines = ["See my comments in the", "text.", ...suffix];
    expect(quotedHistoryOfText(lines)).toBeNull();
  });

  it("still folds when the words sit in separate clauses", () => {
    const lines = ["Any comments?", "The draft is below.", ...suffix];
    expect(quotedHistoryOfText(lines)).toEqual({ at: "trailing", start: 3, end: 7 });
  });
});