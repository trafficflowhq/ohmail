import { describe, expect, it } from "vitest";
import { quotedHistoryOfText } from "../src/quoted-history.js";

/** A reply's letter: the writer's words, a blank line, an attribution and quoted lines. */
const lines = [
  "See attached.",
  "",
  "On Tue, Dec 1, 2026 at 10:00 AM Anna <a@example.org> wrote:",
  "> Invoice 200",
  "> Pay by Friday.",
];

describe("a subject that opens with a direction mark keeps its forward open", () => {
  it("reads a left-to-right mark before the forward prefix as a forward", () => {
    expect(quotedHistoryOfText(lines, { subject: "\u200eFwd: bill" })).toBeNull();
  });

  it("reads a right-to-left mark after a leading tag as a forward", () => {
    expect(quotedHistoryOfText(lines, { subject: "[Team] \u200fWG: bill" })).toBeNull();
  });

  it("still folds a plain reply the way it did before", () => {
    expect(quotedHistoryOfText(lines, { subject: "Re: bill" })).toEqual({
      at: "trailing",
      start: 2,
      end: 5,
    });
  });
});