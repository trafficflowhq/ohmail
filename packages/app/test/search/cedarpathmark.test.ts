/**
 * A term starting with a slash supplies its own left boundary, as the engine's compound lookup does: `/docs/set`
 * marks the complete path at the end of the subject, not the mid-word run inside the first path.
 */
import { describe, expect, it } from "vitest";
import { markedSubject } from "../../src/search/row-words.js";

function hitWith(term: string) {
  return { matches: [{ term, token: term, fuzzy: false }] };
}

function cutOf(subject: string, term: string) {
  return markedSubject(subject, hitWith(term));
}

describe("a slash-leading term carries its own left boundary", () => {
  it("marks the final path, not the run inside setup", () => {
    const subject = "team/docs/setup team/docs/set";
    const cut = cutOf(subject, "/docs/set");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["team/docs/setup team", "/docs/set", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("marks the final path after a longer settings path", () => {
    const subject = "/docs/settings /docs/set";
    const cut = cutOf(subject, "/docs/set");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["/docs/settings ", "/docs/set", ""]);
    expect(cut!.before + cut!.marked + cut!.after).toBe(subject);
  });

  it("falls back to the single mid-word run when no whole one stands", () => {
    const subject = "team/docs/setup";
    const cut = cutOf(subject, "/docs/set");
    expect(cut).not.toBeNull();
    expect([cut!.before, cut!.marked, cut!.after]).toEqual(["team", "/docs/set", "up"]);
  });
});
