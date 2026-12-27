import { describe, expect, it } from "vitest";
import { isForwardSubject, quotedHistoryOfText } from "../src/quoted-history.js";

/** A forward's letter: a greeting, an attribution, and the earlier words below it. */
const letter = ["Hello", "", "On Wed, 1 Jan 2025, Cedar wrote:", "> text", "> more"];

describe("a bracketed forward keeps its letter open", () => {
  for (const subject of ["[Fwd: trip]", "[team] [Fwd: trip]"]) {
    it(`reads "${subject}" as a forward and folds nothing`, () => {
      expect(isForwardSubject(subject)).toBe(true);
      expect(quotedHistoryOfText(letter, { subject })).toBeNull();
    });
  }
});

describe("a bracketed tag before a reply still folds", () => {
  it("reads \"[Fwd: IT] Re: trip\" as no forward", () => {
    expect(isForwardSubject("[Fwd: IT] Re: trip")).toBe(false);
    expect(quotedHistoryOfText(letter, { subject: "[Fwd: IT] Re: trip" })).toEqual({
      at: "trailing",
      start: 2,
      end: 5,
    });
  });
});