import { describe, expect, it } from "vitest";
import { quotedHistoryOfText } from "../src/quoted-history.js";

/**
 * A Turkish forward written with a dotted İ opens the forward token in its ASCII form once the
 * initial folds to plain i: the forwarded text then stays open instead of folding like a reply.
 */
const LINES = ["Please read", "", "On Tuesday, Ada wrote:", "> Gate 4", "> Be there by six."];

describe("a forward prefix opening with a dotted I", () => {
  for (const subject of ["İlt: Plan", "I\u0307LT: Plan"]) {
    it(`keeps the forwarded text open for ${subject}`, () => {
      expect(quotedHistoryOfText(LINES, { subject })).toBeNull();
    });
  }

  it("takes no other word with a dotted initial for a forward", () => {
    for (const subject of ["İ: Plan", "İf: Plan", "İltica: Plan"]) {
      expect(quotedHistoryOfText(LINES, { subject }), subject).toEqual({ at: "trailing", start: 2, end: 5 });
    }
  });

  it("keeps the trailing cut when the dotted forward sits behind a reply prefix", () => {
    expect(quotedHistoryOfText(LINES, { subject: "Re: İlt: Plan" })).toEqual({
      at: "trailing",
      start: 2,
      end: 5,
    });
  });
});
