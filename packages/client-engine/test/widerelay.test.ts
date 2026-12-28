import { describe, expect, it } from "vitest";
import { quotedHistoryOfText } from "../src/quoted-history.js";

/**
 * Fullwidth forwards ("FW" written as ｆ/ｗ letters) open the forward token too: the forwarded
 * text stays open instead of folding like a reply.
 */
const LINES = ["Please read", "", "On Tuesday, a friend wrote:", "> Gate 4", "> Be there by six."];

describe("a fullwidth forward prefix", () => {
  for (const subject of ["Ｆｗｄ：予定", "ＦＷ: Plan"]) {
    it(`keeps the forwarded text open for ${subject}`, () => {
      expect(quotedHistoryOfText(LINES, { subject })).toBeNull();
    });
  }

  it("keeps the trailing cut when the fullwidth forward sits behind a reply prefix", () => {
    expect(quotedHistoryOfText(LINES, { subject: "Re: Ｆｗｄ：予定" })).toEqual({
      at: "trailing",
      start: 2,
      end: 5,
    });
  });
});