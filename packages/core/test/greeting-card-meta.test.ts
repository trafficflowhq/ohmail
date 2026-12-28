import { describe, expect, it } from "vitest";
import { readText, type Decode, type Supports } from "../src/mime-reading.js";

/**
 * A social preview tag before the charset declaration must be stepped past, not read as a label:
 * the greeting's bytes come after the previews and keep their reading from the real declaration.
 */
const decode: Decode = (bytes, charset) => new TextDecoder(charset).decode(bytes);
const supports: Supports = (label) => label.toLowerCase() === "windows-1251";

/** The greeting "Привет" as its six bytes in the windows-1251 table. */
const greeting = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);

const part = { contentType: "text/html", label: undefined } as const;

/** Markup around the greeting, read the way the parser asks a second reading. */
const read = (markup: string) => {
  const bytes = Buffer.concat([Buffer.from(markup, "latin1"), greeting, Buffer.from("</p>", "latin1")]);
  return readText(bytes, bytes.toString(), part, { cut: false, decode, supports });
};

describe("a social preview tag before the charset declaration", () => {
  it("steps past an og:title preview and reads the greeting whole", () => {
    const markup = `<meta property="og:title" content="News"><meta charset="windows-1251"><p>`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}Привет</p>`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("steps past an og:image preview and reads the greeting whole", () => {
    const markup = `<meta property="og:image" content="hero"><meta charset="windows-1251"><p>`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}Привет</p>`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("keeps the damaged reading when an equiv stands on the preview tag", () => {
    const markup = `<meta property="og:title" http-equiv="refresh" content="0"><meta charset="windows-1251"><p>`;
    const out = read(markup);
    expect(out.text).not.toContain("Привет");
    expect(out.improved).toBe(false);
    expect(out.damaged).toBe(true);
  });
});