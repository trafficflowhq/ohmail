/**
 * A search for "art" must mark the whole word art in "Cart art", not the tail of Cart: the match position moves to
 * the first complete word occurrence of the term in the lowered subject when the term stands alone as a word.
 */
import { describe, expect, it } from "vitest";
import { markedSubject } from "../../src/search/row-words.js";

const dottedCapital = "\u0130"; // İ — one code unit, two when lowered

function hitWith(term: string) {
  return { matches: [{ term, token: term, fuzzy: false }] };
}

function cutOf(subject: string, term: string) {
  return markedSubject(subject, hitWith(term));
}

describe("the marked word stands at the whole word", () => {
  it("marks the whole word after Cart, not its tail", () => {
    const subject = "Cart art";
    const cut = cutOf(subject, "art");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["Cart ", "art", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks the whole Plan in a plan-in-Planung subject", () => {
    const subject = "Planung – Plan";
    const cut = cutOf(subject, "plan");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["Planung – ", "Plan", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks the whole ART after a dotted capital", () => {
    const subject = `${dottedCapital} Cart ART`;
    const cut = cutOf(subject, "art");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual([`${dottedCapital} Cart `, "ART", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("still marks the inner word inside a compound it cannot stand alone in", () => {
    const subject = "Planning";
    const cut = cutOf(subject, "plan");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["", "Plan", "ning"]);
  });
});
