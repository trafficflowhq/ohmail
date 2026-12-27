import { expect, it } from "vitest";
import { looksLikeHtmlPreview, snippetOfText } from "../src/message-preview.js";

it("reads a header fragment as markup, entities decoded", () => {
  const text = "<header>Train &amp; bus</header>";
  expect(looksLikeHtmlPreview(text)).toBe(true);
  expect(snippetOfText(text)).toBe("Train & bus");
});

it("reads a main fragment as markup case-insensitively", () => {
  const text = '<MAIN role="main"><p>Delivery tomorrow</p></MAIN>';
  expect(looksLikeHtmlPreview(text)).toBe(true);
  expect(snippetOfText(text)).toBe("Delivery tomorrow");
});

it("keeps prose that merely begins with a header tag", () => {
  const text = "<header> means the page heading";
  expect(looksLikeHtmlPreview(text)).toBe(false);
  expect(snippetOfText(text)).toBe(text);
});