/**
 * THE MARKED WORD AFTER A DOTTED CAPITAL: lowercasing İ adds a code unit, so the lowered subject's positions no
 * longer line up with the original; the mark must still cut the original subject at the whole matched word.
 */
import { describe, expect, it } from "vitest";
import { markedSubject } from "../../src/search/row-words.js";

const dottedCapital = "\u0130"; // İ — one code unit, two when lowered
const dottedSmall = "i\u0307"; // i with combining dot — two code units already
const bicycle = "\u{1F6B2}";

function hitWith(term: string) {
  return { matches: [{ term, token: term, fuzzy: false }] };
}

function cutOf(subject: string, term: string) {
  return markedSubject(subject, hitWith(term));
}

describe("the marked word after a dotted capital", () => {
  it("marks the whole word that follows a dotted capital", () => {
    const subject = `${dottedCapital} Plan!`;
    const cut = cutOf(subject, "plan");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual([`${dottedCapital} `, "Plan", "!"]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks the dotted capital itself when the word is the plain i", () => {
    const subject = `${dottedCapital}!`;
    const cut = cutOf(subject, "i");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["", dottedCapital, "!"]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks the dotted capital itself when the word is already i with a dot", () => {
    const subject = `${dottedCapital}!`;
    const cut = cutOf(subject, dottedSmall);
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["", dottedCapital, "!"]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks a subject written as i with a dot when the word is the dotted capital", () => {
    const subject = `${dottedSmall}!`;
    const cut = cutOf(subject, dottedCapital);
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["", dottedSmall, "!"]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks the word after a wide character that lowering keeps at one width", () => {
    const subject = `${bicycle} Plan`;
    const cut = cutOf(subject, "PLAN");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual([`${bicycle} `, "Plan", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("says null when no match term stands in the subject", () => {
    expect(cutOf("Plan this", "absent word")).toBeNull();
  });
});
