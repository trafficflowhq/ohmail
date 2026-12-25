import { describe, expect, it, vi } from "vitest";
import { onlyParagraphs } from "../src/microsoft/notes.js";

describe("style closing lookup", () => {
  it("lowers the whole body at most once when it walks many style blocks", () => {
    const markup = "<!-- converted from text -->" + "<STYLE>x</STYLE>".repeat(1000) + "<body>Clay</body>";
    const spy = vi.spyOn(String.prototype, "toLowerCase");
    let result: boolean;
    let wholeInput: number;
    try {
      result = onlyParagraphs(markup);
      // Only the whole input counts; a tag name is a slice, not the input.
      wholeInput = spy.mock.contexts.filter((context) => String(context) === markup).length;
    } finally {
      spy.mockRestore();
    }
    expect(result).toBe(true);
    expect(wholeInput).toBe(1);
  });

  it("keeps the answers it gave before", () => {
    expect(onlyParagraphs("<p>First</p><div>Second</div>")).toBe(true);
    expect(onlyParagraphs("<!-- converted from text --><style>x<p>Clay</p>")).toBe(false);
    expect(onlyParagraphs("<!-- converted from text --><body><p>Clay</p><style>x</style>")).toBe(false);
    expect(onlyParagraphs('<p><a href="https://pottery.example/">Sheet</a></p>')).toBe(false);
  });
});
