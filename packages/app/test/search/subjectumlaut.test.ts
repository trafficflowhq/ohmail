/**
 * The engine composes its terms (NFC); a subject spelled with decomposed umlauts then misses the literal cut.
 * The miss retries on the composed subject, and the mark must land on the original characters and casing.
 */
import { describe, expect, it } from "vitest";
import { markedSubject } from "../../src/search/row-words.js";

function hitWith(term: string) {
  return { matches: [{ term, token: term, fuzzy: false }] };
}

describe("a decomposed spelling still marks", () => {
  it("marks a decomposed umlaut subject the composed term found", () => {
    const subject = "Märzplan";
    const cut = markedSubject(subject, hitWith("m\u00e4rzplan"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["", "Märzplan", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks the accented word the composed term found behind a lowering capital", () => {
    const subject = "İ Café bis";
    const cut = markedSubject(subject, hitWith("café"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["İ ", "Café", " bis"]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("still marks only the second of two spellings of the same word", () => {
    const subject = "Café Cafe";
    const cut = markedSubject(subject, hitWith("cafe"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["Café ", "Cafe", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });
});
