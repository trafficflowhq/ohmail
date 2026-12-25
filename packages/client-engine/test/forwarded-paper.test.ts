import { describe, expect, it } from "vitest";
import { isForwardSubject, quotedHistoryOfText } from "../src/quoted-history.js";

/** A forward's letter: a greeting, an attribution, and the earlier words below it. */
const letter = ["Hello", "", "On Wed, 1 Jan 2025, Cedar wrote:", "> text", "> more"];

describe("a forward in another language keeps its letter open", () => {
  for (const subject of ["Enc: trip", "转发：trip", "WG[2]: trip", "[list] Fwd: trip"]) {
    it(`reads "${subject}" as a forward and folds nothing`, () => {
      expect(isForwardSubject(subject)).toBe(true);
      expect(quotedHistoryOfText(letter, { subject })).toBeNull();
    });
  }
});

describe("a reply's subject still folds the history", () => {
  for (const subject of ["AW: Fwd: trip", "VS: trip"]) {
    it(`reads "${subject}" as no forward`, () => {
      expect(isForwardSubject(subject)).toBe(false);
      expect(quotedHistoryOfText(letter, { subject })).toEqual({ at: "trailing", start: 2, end: 5 });
    });
  }

  it("reads a missing subject as no forward", () => {
    expect(isForwardSubject(null)).toBe(false);
    expect(isForwardSubject(undefined)).toBe(false);
  });
});