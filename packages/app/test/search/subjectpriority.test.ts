/**
 * The mark ranks the whole composed word before a mere prefix: a decomposed spelling still lands on the full
 * word the composed term found, and an unaccented term falls back to the original spelling.
 */
import { describe, expect, it } from "vitest";
import { markedSubject } from "../../src/search/row-words.js";

function hitWith(...terms: string[]) {
  return { matches: terms.map((term) => ({ term, token: term, fuzzy: false })) };
}

describe("the whole composed word ranks before a prefix", () => {
  it("marks the decomposed word beside a longer composed one, not its prefix", () => {
    const subject = "M\u00e4rzplan Ma\u0308rz";
    const cut = markedSubject(subject, hitWith("m\u00e4rz"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["M\u00e4rzplan ", "Ma\u0308rz", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks the accented word the terms name, not the plain word after it", () => {
    const subject = "Cafe\u0301 Berlin";
    const cut = markedSubject(subject, hitWith("caf\u00e9", "berlin"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["", "Cafe\u0301", " Berlin"]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks the whole decomposed word for an unaccented term", () => {
    const subject = "Cafe\u0301";
    const cut = markedSubject(subject, hitWith("cafe"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["", "Cafe\u0301", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });
});
