import { expect, it } from "vitest";
import { looksLikeHtmlPreview, snippetOfText } from "../src/message-preview.js";

it("sees HTML markup past a leading direction mark", () => {
  const marked = "\u200f<html><body>Total &amp; VAT</body></html>";
  expect(looksLikeHtmlPreview(marked)).toBe(true);
  expect(snippetOfText(marked)).toBe("Total & VAT");
});

it("falls back to the html body past a run of direction marks", () => {
  const marks = "\u200e".repeat(512);
  expect(snippetOfText(marks, "<p>Pickup Friday</p>")).toBe("Pickup Friday");
});

it("keeps a direction mark before ordinary words as written and plain", () => {
  expect(looksLikeHtmlPreview("\u200fשלום 42")).toBe(false);
  expect(snippetOfText("\u200fשלום 42")).toBe("\u200fשלום 42");
});