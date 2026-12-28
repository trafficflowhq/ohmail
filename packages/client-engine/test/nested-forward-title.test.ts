import { describe, expect, it } from "vitest";
import { isForwardSubject, quotedHistoryOfText } from "../src/quoted-history.js";

/** A forward's letter: a greeting, an attribution, and the earlier words below it. */
const letter = ["Hello", "", "On Wed, 1 Jan 2025, the sender wrote:", "> text", "> more"];

describe("a nested bracket keeps the letter open", () => {
  for (const subject of ["[Fwd: [team] trip]", "[team] [Fwd: [team] trip]"]) {
    it(`reads "${subject}" as a forward and folds nothing`, () => {
      expect(isForwardSubject(subject)).toBe(true);
      expect(quotedHistoryOfText(letter, { subject })).toBeNull();
    });
  }
});

describe("a tag before a reply still folds", () => {
  it("reads \"[Fwd: IT] Re: trip\" as no forward", () => {
    expect(isForwardSubject("[Fwd: IT] Re: trip")).toBe(false);
    expect(quotedHistoryOfText(letter, { subject: "[Fwd: IT] Re: trip" })).toEqual({
      at: "trailing",
      start: 2,
      end: 5,
    });
  });
});
describe("a bracket around or before the prefix keeps the answer it had", () => {
  it.each(["[[team] Fwd: trip]", "[[team] Fwd: trip", "[team] [list] Fwd: trip", "[Fwd: trip]"])('reads "%s" as a forward', (subject) => {
    expect(isForwardSubject(subject)).toBe(true);
    expect(quotedHistoryOfText(letter, { subject })).toBeNull();
  });
  it.each(["[[[", "[]", "[team]", "[team] trip", `${"[".repeat(400)}Fwd: trip`])('reads "%s" as no forward', (subject) => {
    expect(isForwardSubject(subject)).toBe(false);
  });
});
