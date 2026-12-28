import { expect, it } from "vitest";
import { looksLikeHtmlPreview, snippetOfText } from "../src/message-preview.js";

// Each pair: markup fragment in, readable preview out.
const READABLE = [
  [`<time datetime="2026-12-30">Wednesday</time>`, "Wednesday"],
  [`<figure><figcaption>Train &amp; bus</figcaption></figure>`, "Train & bus"],
  [`<address>Shop &amp; Co</address>`, "Shop & Co"],
  [`<code>AB&amp;CD</code> valid`, "AB&CD valid"],
  [`<FIGCAPTION>Gate 3</FIGCAPTION>`, "Gate 3"],
] as const;

it.each(READABLE)("reads the fragment markup and shows its words", (text, preview) => {
  expect(looksLikeHtmlPreview(text)).toBe(true);
  expect(snippetOfText(text)).toBe(preview);
});

it("keeps prose that merely mentions a time tag", () => {
  const text = "<time> is a tag";
  expect(looksLikeHtmlPreview(text)).toBe(false);
  expect(snippetOfText(text)).toBe(text);
});