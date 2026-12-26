import { describe, it, expect } from "vitest";
import {
  prepareHtmlForStorage,
  STRIPPED_DATA_URI,
  HTML_TRUNCATION_MARKER,
} from "../src/html-storage.js";

/** base64 folded at line ends with CRLF between, the shape a MIME sender inlines. */
const foldedPayload = Array(3500).fill("A".repeat(76)).join("\r\n");

const wrappedPicture = (quote: string): string =>
  `<img src=${quote}data:image/png;base64,${foldedPayload}${quote}><p>Gate 7</p>`;

describe("a line-wrapped inline image larger than the cap", () => {
  it("keeps the words after a double-quoted wrapped src", () => {
    const out = prepareHtmlForStorage(wrappedPicture('"'))!;
    expect(out).not.toContain(HTML_TRUNCATION_MARKER);
    expect(out).toBe(`<img src="${STRIPPED_DATA_URI}"><p>Gate 7</p>`);
  });

  it("keeps the words after a single-quoted wrapped src", () => {
    const out = prepareHtmlForStorage(wrappedPicture("'"))!;
    expect(out).toBe(`<img src='${STRIPPED_DATA_URI}'><p>Gate 7</p>`);
    expect(out).not.toContain(HTML_TRUNCATION_MARKER);
    expect(out.startsWith("<img src=")).toBe(true);
  });

  it("rescues both pictures when two wrapped lines share one body", () => {
    const html = wrappedPicture('"') + wrappedPicture('"');
    const out = prepareHtmlForStorage(html)!;
    expect(out).toBe(`<img src="${STRIPPED_DATA_URI}"><p>Gate 7</p>`.repeat(2));
    expect(out).not.toContain(HTML_TRUNCATION_MARKER);
  });
});