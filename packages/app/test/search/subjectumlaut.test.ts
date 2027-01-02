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

  it("marks a word with a dotted capital I that the plain letter found", () => {
    for (const word of ["\u0130stanbul", "I\u0307stanbul"]) {
      const cut = markedSubject(`Ankunft in ${word} um 9`, hitWith("istanbul"));
      expect([cut?.before, cut?.marked, cut?.after]).toEqual(["Ankunft in ", word, " um 9"]);
    }
  });

  it("still marks only the second of two spellings of the same word", () => {
    const subject = "Café Cafe";
    const cut = markedSubject(subject, hitWith("cafe"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["Café ", "Cafe", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });
});

it("maps the mark after one shortened grapheme and over another", () => {
  const word = "i\u0307stanbul";
  const cut = markedSubject("I\u0307 " + word + " bis", hitWith("istanbul"));
  expect(cut).toEqual({ before: "I\u0307 ", marked: word, after: " bis" });
});

it("marks the address that matched when two addresses differ by a dotted letter", () => {
  const dotted = "i\u0307kbal@example.invalid";
  const plain = "ikbal@example.invalid";
  const cut = markedSubject(`From ${dotted} to ${plain}`, hitWith(plain));
  expect(cut).toEqual({ before: `From ${dotted} to `, marked: plain, after: "" });
});

it("marks the first whole term when a word and an address both match", () => {
  const address = "info@example.invalid";
  const hit = { matches: [...hitWith("budget").matches, ...hitWith(address).matches] };
  expect(markedSubject(`Budget for ${address}`, hit)).toEqual({
    before: "",
    marked: "Budget",
    after: ` for ${address}`,
  });
});

it("marks the original spelling of an address with a decomposed domain", () => {
  const address = "info@bu\u0308cher.example";
  expect(markedSubject(`Mail for ${address} today`, hitWith("info@bücher.example"))).toEqual({
    before: "Mail for ",
    marked: address,
    after: " today",
  });
});
