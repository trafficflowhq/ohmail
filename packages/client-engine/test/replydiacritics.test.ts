import { describe, expect, it } from "vitest";
import { quotedHistoryOfText } from "../src/quoted-history.js";

/** A reply's letter: the writer's new words, a blank, the introduction, then the quoted history. */
const letter = (intro: string) => ["Merci beaucoup !", "", intro, "> Hallo,", "> test test test", "> Bye"];

const FRENCH = "Le 12 mars 2026, Luc a écrit :";
const SPANISH = "El 12 marzo 2026, Luis escribió:";

describe("a reply introduction folds when its accents arrive in two parts", () => {
  it("folds a French introduction whose accents are separate letters", () => {
    expect(quotedHistoryOfText(letter(FRENCH.normalize("NFD")))).toEqual({ at: "trailing", start: 2, end: 6 });
  });

  it("folds a Spanish introduction whose accents are separate letters", () => {
    expect(quotedHistoryOfText(letter(SPANISH.normalize("NFD")))).toEqual({ at: "trailing", start: 2, end: 6 });
  });

  it("folds the French introduction the same way when it is already composed", () => {
    expect(quotedHistoryOfText(letter(FRENCH))).toEqual({ at: "trailing", start: 2, end: 6 });
  });
});