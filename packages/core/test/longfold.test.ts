import { describe, it, expect } from "vitest";
import {
  prepareHtmlForStorage,
  STRIPPED_DATA_URI,
  HTML_TRUNCATION_MARKER,
} from "../src/html-storage.js";

/** Fold the payload at the given column width, the shape a MIME sender inlines. */
const foldedPayload = (width: number): string =>
  Array(Math.ceil(270000 / width)).fill("A".repeat(width)).join("\r\n");

const wrappedPicture = (width: number): string =>
  `<img src="data:image/png;base64,${foldedPayload(width)}"><p>Gate 7</p>`;

describe("a folded inline image with long lines", () => {
  it.each([512, 768])("keeps the words after a %i-column wrapped src", (width) => {
    const out = prepareHtmlForStorage(wrappedPicture(width))!;
    expect(out).not.toContain(HTML_TRUNCATION_MARKER);
    expect(out).toBe(`<img src="${STRIPPED_DATA_URI}"><p>Gate 7</p>`);
  });

  it("gives the same complete answer as the narrow-fold control", () => {
    const out = prepareHtmlForStorage(wrappedPicture(76))!;
    expect(out).not.toContain(HTML_TRUNCATION_MARKER);
    expect(out).toBe(`<img src="${STRIPPED_DATA_URI}"><p>Gate 7</p>`);
  });
});