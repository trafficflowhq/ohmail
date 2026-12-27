import { describe, it, expect } from "vitest";
import {
  prepareHtmlForStorage,
  STRIPPED_DATA_URI,
  HTML_TRUNCATION_MARKER,
} from "../src/html-storage.js";

/** Same folded MIME shape as the sister test: base64 lines joined with CRLF. */
const foldedPayload = Array(3500).fill("A".repeat(76)).join("\r\n");

describe("an oversized inline picture whose src attribute is itself wrapped", () => {
  it("keeps the words after a double-quoted src wrapped with line breaks around the equals", () => {
    const html = `<img src=\r\n "data:image/png;base64,${foldedPayload}"><p>Gate 7</p>`;
    const out = prepareHtmlForStorage(html)!;
    expect(out).not.toContain(HTML_TRUNCATION_MARKER);
    expect(out).toBe(`<img src=\r\n "${STRIPPED_DATA_URI}"><p>Gate 7</p>`);
  });

  it("keeps the words after a single-quoted src wrapped after the opening quote", () => {
    const html = `<img src = '\n  data:image/png;base64,${foldedPayload}'><p>Gate 7</p>`;
    const out = prepareHtmlForStorage(html)!;
    expect(out).toBe(`<img src = '${STRIPPED_DATA_URI}'><p>Gate 7</p>`);
    expect(out).not.toContain(HTML_TRUNCATION_MARKER);
  });

  it("leaves a small wrapped src byte for byte", () => {
    const html = `<img src = '\n  data:image/png;base64,AAAAB\r\nBBBB'><p>Gate 7</p>`;
    expect(prepareHtmlForStorage(html)).toBe(html);
  });
});