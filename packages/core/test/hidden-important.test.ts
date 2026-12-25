import { describe, expect, it } from "vitest";
import { htmlWords } from "../src/html-text.js";

describe("hidden preheader with a spaced exclamation", () => {
  it("hides a block whose declaration has a space before important", () => {
    expect(htmlWords('<div style="display:none ! important">hidden</div><p>News</p>')).toBe("News");
  });

  it("hides a spaced uppercase declaration with a nested span", () => {
    const html =
      '<div style="color:red; DISPLAY: none !\tIMPORTANT ; color:blue">hidden<span>deeper</span></div><p>News</p>';
    expect(htmlWords(html)).toBe("News");
  });

  it("still hides plain display none", () => {
    expect(htmlWords('<div style="display:none">hidden</div><p>News</p>')).toBe("News");
  });

  it("still hides display none glued to important", () => {
    expect(htmlWords('<div style="display:none!important">hidden</div><p>News</p>')).toBe("News");
  });

  it("keeps the words when the value is a longer word than important", () => {
    expect(htmlWords('<div style="display:none !importantish">hidden</div><p>News</p>')).toBe(
      "hidden\n\nNews",
    );
  });

  it("keeps the words when only the property name looks hidden", () => {
    expect(htmlWords('<div style="x-display:none">hidden</div><p>News</p>')).toBe("hidden\n\nNews");
  });

  it.each([
    ["display:none ! important;display:block!important", false],
    ["display:none;display:block", false],
    ["display:block;display:none", true],
    ["display:none!important;display:block", true],
    ["display:block!important;display:none", false],
    ["display:none;display:bogus", true],
    ["display:none;display:-webkit-box", false],
    ["display:none;display:inline flex", false],
    ["display:none\u00a0! important", false],
    ["display:none ! important\u00a0", false],
  ])("the last display that counts decides: %s", (style, hidden) => {
    expect(htmlWords(`<div style="${style}">Invoice</div><p>News</p>`)).toBe(hidden ? "News" : "Invoice\n\nNews");
  });

  it("reads a style of many displays and long runs of spaces at once", () => {
    const style = "display:none;".repeat(8_000) + "display" + " ".repeat(60_000) + "x";
    const start = performance.now();
    expect(htmlWords(`<div style="${style}">hidden</div><p>News</p>`)).toBe("News");
    expect(performance.now() - start).toBeLessThan(200);
  });
});
