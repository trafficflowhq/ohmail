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
});
