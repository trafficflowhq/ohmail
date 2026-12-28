/**
 * A folded picture that folds with SPACES or TABS instead of CRLF: the rescue only looked for
 * \r\n, so the body rode into truncation whole and lost everything after the picture.
 */
import { expect, it } from "vitest";
import {
  HTML_TRUNCATION_MARKER,
  STRIPPED_DATA_URI,
  prepareHtmlForStorage,
} from "../src/html-storage.js";

const img = (folded: string): string =>
  `<img src="data:image/png;base64,${folded}"><p>Gate 7</p>`;

it("keeps Gate 7 when the picture folds with spaces", () => {
  const out = prepareHtmlForStorage(
    img(Array(540).fill("A".repeat(512)).join(" "))
  );
  expect(out).toBe(
    `<img src="${STRIPPED_DATA_URI}"><p>Gate 7</p>`
  );
  expect(out).not.toContain(HTML_TRUNCATION_MARKER);
});

it("keeps Gate 7 when the picture folds with tabs", () => {
  const out = prepareHtmlForStorage(
    img(Array(3600).fill("A".repeat(76)).join("\t"))
  );
  expect(out).toBe(
    `<img src="${STRIPPED_DATA_URI}"><p>Gate 7</p>`
  );
  expect(out).not.toContain(HTML_TRUNCATION_MARKER);
});

it("leaves a space-folded picture that fits the cap byte-for-byte alone", () => {
  const input = img(Array(20).fill("A".repeat(76)).join(" "));
  expect(prepareHtmlForStorage(input)).toBe(input);
});