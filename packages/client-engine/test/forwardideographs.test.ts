import { describe, expect, it } from "vitest";
import { isForwardSubject, quotedHistoryOfText } from "../src/quoted-history.js";

/** A forward's letter: a greeting, an attribution, and the earlier words below it. */
const letter = ["Hello", "", "On Wed, 1 Jan 2025, Cedar wrote:", "> text", "> more"];

describe("forward spellings the stored token table does not cover", () => {
  for (const subject of ["轉發：行程", "転送: 予定", "I\u0307LT: Plan"]) {
    it(`reads "${subject}" as a forward and folds nothing`, () => {
      expect(isForwardSubject(subject)).toBe(true);
      expect(quotedHistoryOfText(letter, { subject })).toBeNull();
    });
  }

  it("reads the reply prefix in front of a Chinese forward spelling as no forward", () => {
    expect(isForwardSubject("AW: 轉發：行程")).toBe(false);
    expect(quotedHistoryOfText(letter, { subject: "AW: 轉發：行程" })).toEqual({
      at: "trailing",
      start: 2,
      end: 5,
    });
  });
});