/**
 * A sender word that also hides inside another word must not take the mark away from the real match: for
 * "Cart invoice" with the terms art and invoice, the whole word invoice is the one marked.
 */
import { describe, expect, it } from "vitest";
import { markedSubject } from "../../src/search/row-words.js";

function hitWithTerms(...terms: string[]) {
  return { matches: terms.map((term) => ({ term, token: term, fuzzy: false })) };
}

describe("the matching word wins over a term hidden inside another", () => {
  it("marks the whole invoice when art only hides inside Cart", () => {
    const cut = markedSubject("Cart invoice", hitWithTerms("art", "invoice"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["Cart ", "invoice", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe("Cart invoice");
  });

  it("falls back to the inner art when no term stands whole in the subject", () => {
    const cut = markedSubject("Cart invoiced", hitWithTerms("art", "invoice"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["C", "art", " invoiced"]);
    expect(cut!.before + cut!.marked + cut!.after).toBe("Cart invoiced");
  });
});
