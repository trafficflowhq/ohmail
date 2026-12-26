/**
 * A combining accent after the match belongs to the word, not to its end: a search for "cafe" in "Café Cafe"
 * marks the plain second word, and "rzplan" in "Märzplan rzplan" marks the whole second word.
 */
import { describe, expect, it } from "vitest";
import { markedSubject } from "../../src/search/row-words.js";

const accentedE = "Cafe\u0301"; // Cafe with a combining acute accent
const umlautA = "Ma\u0308rzplan"; // Marzplan with a combining diaeresis

function hitWith(term: string) {
  return { matches: [{ term, token: term, fuzzy: false }] };
}

function cutOf(subject: string, term: string) {
  return markedSubject(subject, hitWith(term));
}

describe("a combining mark ends no word", () => {
  it("marks the plain word after an accented word", () => {
    const subject = `${accentedE} Cafe`;
    const cut = cutOf(subject, "cafe");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual([`${accentedE} `, "Cafe", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks the word that stands after a mark inside an accented compound", () => {
    const subject = `${umlautA} rzplan`;
    const cut = cutOf(subject, "rzplan");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual([`${umlautA} `, "rzplan", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("still marks the inner word inside a compound it cannot stand alone in", () => {
    const subject = "Planning";
    const cut = cutOf(subject, "plan");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["", "Plan", "ning"]);
  });
});
