import { describe, expect, it } from "vitest";
import { quotedHistoryOfText } from "../src/quoted-history.js";

/**
 * Fullwidth forwards written in the display spelling (ＦＷ／ＷＧ with a fullwidth colon)
 * open the forward token too: the forwarded text stays open instead of folding like a reply.
 */
const LINES = ["Please read", "", "On Tuesday, a friend wrote:", "> Gate 4", "> Be there by six."];

describe("a fullwidth forward prefix", () => {
  for (const subject of ["ＦＷ［２］：予定", "ＷＧ：Plan"]) {
    it(`keeps the forwarded text open for ${subject}`, () => {
      expect(quotedHistoryOfText(LINES, { subject })).toBeNull();
    });
  }

  it("keeps the trailing cut when the fullwidth forward sits behind a reply prefix", () => {
    expect(quotedHistoryOfText(LINES, { subject: "Re: ＷＧ：Plan" })).toEqual({
      at: "trailing",
      start: 2,
      end: 5,
    });
  });
});