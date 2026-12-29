/**
 * A search prefix that matched only part of a word: the mark goes to the occurrence that starts at a word
 * boundary, not to the run inside an older spelling of the same name.
 */
import { describe, expect, it } from "vitest";
import { markedSubject } from "../../src/search/row-words.js";

function hitWith(term: string) {
  return { matches: [{ term, token: term, fuzzy: false }] };
}

describe("a prefix that matched part of a file name", () => {
  it("marks the report at the boundary, not the run inside the older name", () => {
    const cut = markedSubject("OldReport.pdf → Report.pdf", hitWith("report.p"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["OldReport.pdf → ", "Report.p", "df"]);
  });

  it("marks the real folder's path, not the run inside a longer folder name", () => {
    const cut = markedSubject("mydocs/setup or docs/setup", hitWith("docs/set"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["mydocs/setup or ", "docs/set", "up"]);
  });

  it("still prefers the last whole occurrence over an earlier partial one", () => {
    const cut = markedSubject("docs/setup or docs/set", hitWith("docs/set"));
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["docs/setup or ", "docs/set", ""]);
  });
});
