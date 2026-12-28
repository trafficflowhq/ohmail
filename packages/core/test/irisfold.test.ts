/**
 * A fold (CRLF or a tab) between the image subtype's semicolon and `base64` was invisible: the
 * regex demanded `;base64,` with no gap, so the whole body rode into truncation and the words
 * below the picture were lost.
 */
import { expect, it } from "vitest";
import {
  HTML_TRUNCATION_MARKER,
  STRIPPED_DATA_URI,
  prepareHtmlForStorage,
} from "../src/html-storage.js";

const imgWithGap = (gap: string, payload: string): string =>
  `<img src="data:image/png;${gap}base64,${payload}"><p>Gate 7</p>`;

it("strips an over-cap picture folded between the semicolon and base64", () => {
  const out = prepareHtmlForStorage(imgWithGap("\r\n", "A".repeat(270000)));
  expect(out).toBe(`<img src="${STRIPPED_DATA_URI}"><p>Gate 7</p>`);
  expect(out).not.toContain(HTML_TRUNCATION_MARKER);
});

it("strips a tab-folded over-cap picture folded between the semicolon and base64", () => {
  const out = prepareHtmlForStorage(imgWithGap("\t", "A".repeat(270000)));
  expect(out).toBe(`<img src="${STRIPPED_DATA_URI}"><p>Gate 7</p>`);
  expect(out).not.toContain(HTML_TRUNCATION_MARKER);
});

it("leaves a fitting picture folded between the semicolon and base64 alone", () => {
  const input = imgWithGap("\r\n", "A".repeat(600));
  expect(prepareHtmlForStorage(input)).toBe(input);
});
it("strips an over-cap picture whose fold continues with a space", () => {
  const out = prepareHtmlForStorage(imgWithGap("\r\n ", "A".repeat(270000)));
  expect(out).toBe(`<img src="${STRIPPED_DATA_URI}"><p>Gate 7</p>`);
});
