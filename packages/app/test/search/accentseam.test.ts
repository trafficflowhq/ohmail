/**
 * The accent seam: an accent right behind a matched word stands in that word, not in the gap after it —
 * even where the word behind a lowering capital was found through the fallback, or after a run of marks.
 */
import { describe, expect, it } from "vitest";
import { markedSubject } from "../../src/search/row-words.js";

function hitWith(term: string) {
  return { matches: [{ term, token: term, fuzzy: false }] };
}

describe("the accent stays with the highlighted word", () => {
  it("pulls one combining accent into the mark", () => {
    const subject = "Cafe\u0301 today";
    const cut = markedSubject(subject, hitWith("cafe"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["", "Cafe\u0301", " today"]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("pulls a run of accents into the mark behind a lowering capital", () => {
    const subject = "\u0130 Cafe\u0301\u0323";
    const cut = markedSubject(subject, hitWith("cafe"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["\u0130 ", "Cafe\u0301\u0323", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks the plain word that stands after an accented one", () => {
    const subject = "Cafe\u0301 Cafe";
    const cut = markedSubject(subject, hitWith("cafe"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["Cafe\u0301 ", "Cafe", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks a word written with its vowel signs where the plain word was typed, and only that word", () => {
    const pointed = String.fromCharCode(0x0633, 0x064e, 0x0644, 0x064e, 0x0627, 0x0645);
    const plain = String.fromCharCode(0x0633, 0x0644, 0x0627, 0x0645);
    const longer = `${plain}${String.fromCharCode(0x0629)}`;
    const hebrew = String.fromCharCode(0x05d1, 0x05b0, 0x05bc, 0x05e8, 0x05b4, 0x05d9, 0x05ea);
    const hebrewPlain = String.fromCharCode(0x05d1, 0x05e8, 0x05d9, 0x05ea);
    for (const [subject, term, cut] of [
      [`${pointed} ${longer}`, plain, ["", pointed, ` ${longer}`]],
      [`${longer} ${pointed}`, plain, [`${longer} `, pointed, ""]],
      [pointed, plain, ["", pointed, ""]],
      [`the ${hebrew} again`, hebrewPlain, ["the ", hebrew, " again"]],
    ] as const) {
      const found = markedSubject(subject, hitWith(term));
      expect([found?.before, found?.marked, found?.after]).toEqual(cut);
    }
  });
});
