import { describe, it, expect } from "vitest";
import { prepareHtmlForStorage, STRIPPED_DATA_URI } from "../src/html-storage.js";

/** base64 folded at line ends with CRLF, the shape a MIME sender inlines; over the storage cap. */
const foldedPayload = ("A".repeat(76) + "\r\n").repeat(3600);

const tableWithAttribute = (attribute: string, payload: string): string =>
  `<table ${attribute}="data:image/png;base64,${payload}"><tr><td>Gate 7</td></tr></table>`;

describe("a folded table background image", () => {
  it("keeps the words after a lower-case background picture", () => {
    const out = prepareHtmlForStorage(tableWithAttribute("background", foldedPayload))!;
    expect(out).toBe(
      `<table background="${STRIPPED_DATA_URI}"><tr><td>Gate 7</td></tr></table>`,
    );
  });

  it("keeps the words after an upper-case BACKGROUND picture", () => {
    const out = prepareHtmlForStorage(tableWithAttribute("BACKGROUND", foldedPayload))!;
    expect(out).toBe(
      `<table BACKGROUND="${STRIPPED_DATA_URI}"><tr><td>Gate 7</td></tr></table>`,
    );
  });

  it("leaves a small folded background picture alone", () => {
    const html = tableWithAttribute("background", "QUJD\r\nREVG");
    expect(prepareHtmlForStorage(html)).toBe(html);
  });
});