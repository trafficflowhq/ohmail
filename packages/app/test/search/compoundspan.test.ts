/**
 * A compound term (dashes or dots inside) that matches a whole word keeps its interior punctuation and is
 * marked at the complete match, not at an earlier occurrence inside a longer word.
 */
import { describe, expect, it } from "vitest";
import { markedSubject } from "../../src/search/row-words.js";

function hitWith(term: string) {
  return { matches: [{ term, token: term, fuzzy: false }] };
}

function cutOf(subject: string, term: string) {
  return markedSubject(subject, hitWith(term));
}

describe("the marked span keeps the compound whole", () => {
  it("marks the complete report.pdf, not the first occurrence inside report.pdfx", () => {
    const subject = "report.pdfx report.pdf";
    const cut = cutOf(subject, "report.pdf");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["report.pdfx ", "report.pdf", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks the complete Ab-Plan, not the ab-plan inside Vorab-Planung", () => {
    const subject = "Vorab-Planung Ab-Plan";
    const cut = cutOf(subject, "ab-plan");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["Vorab-Planung ", "Ab-Plan", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("still marks the interior fragment of a longer compound", () => {
    const subject = "Plan-Ableitung";
    const cut = cutOf(subject, "plan-a");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["", "Plan-A", "bleitung"]);
  });
});
