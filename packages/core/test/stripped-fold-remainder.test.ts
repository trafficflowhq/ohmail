import { describe, it, expect } from "vitest";
import {
  prepareHtmlForStorage,
  STRIPPED_DATA_URI,
  STRIP_DATA_URI_MIN_CHARS,
} from "../src/html-storage.js";

/** The folded picture from the outage: 275 lines of 512 characters, joined with CRLF. */
const foldedPayload = Array(275).fill("A".repeat(512)).join("\r\n");
const foldedImg = (tail: string): string =>
  `<img src="data:image/png;base64,${foldedPayload}${tail}">`;

describe("encoded lines left behind by stripped folded pictures", () => {
  it("keeps Gate 7 after two of them in a row", () => {
    const out = prepareHtmlForStorage(foldedImg("") + foldedImg("") + "<p>Gate 7</p>")!;
    expect(out).toBe(
      `<img src="${STRIPPED_DATA_URI}"><img src="${STRIPPED_DATA_URI}"><p>Gate 7</p>`
    );
  });

  it("keeps the words after one of them and many wide characters", () => {
    const out = prepareHtmlForStorage(foldedImg("") + "界".repeat(44000))!;
    expect(out).toBe(`<img src="${STRIPPED_DATA_URI}">` + "界".repeat(44000));
  });

  it("leaves one tag alone as just the clean marker", () => {
    const out = prepareHtmlForStorage(foldedImg(""))!;
    expect(out).toBe(`<img src="${STRIPPED_DATA_URI}">`);
  });

  it("keeps one tag with narrow folds byte for byte", () => {
    const img = `<img src="data:image/png;base64,${Array(275)
      .fill("A".repeat(76))
      .join("\r\n")}">`;
    expect(prepareHtmlForStorage(img)).toBe(img);
  });
});