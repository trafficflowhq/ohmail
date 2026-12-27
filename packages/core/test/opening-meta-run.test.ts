import { describe, expect, it } from "vitest";
import { readText, type Decode, type Supports } from "../src/mime-reading.js";

/**
 * A declaration need not stand in the first opening meta tag: pages open with a viewport or a
 * generator stamp first. Only real non-declaring metadata steps past; a body tag ends the opening.
 */
const decode: Decode = (bytes, charset) => new TextDecoder(charset).decode(bytes);
const supports: Supports = (label) => label.toLowerCase() === "windows-1251";

/** The greeting "Привет" as its six bytes in the windows-1251 table. */
const greeting = Buffer.from("cff0e8e2e5f2", "hex");

const part = { contentType: "text/html", label: undefined } as const;

/** Markup before a paragraph holding the greeting's bytes, read the way the parser asks a second reading. */
const read = (markup: string) => {
  const bytes = Buffer.concat([
    Buffer.from(markup, "latin1"),
    Buffer.from("<p>", "latin1"),
    greeting,
    Buffer.from("</p>", "latin1"),
  ]);
  return readText(bytes, bytes.toString(), part, { cut: false, decode, supports });
};

const declare = `<meta charset=windows-1251>`;

describe("metadata before the declaration", () => {
  it("reads the greeting behind a viewport tag", () => {
    const markup = `<meta name="viewport" content="width=device-width">${declare}`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}<p>Привет</p>`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("reads the greeting behind a generator tag", () => {
    const markup = `<meta name=generator content=Word>${declare}`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}<p>Привет</p>`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("keeps the six replacement signs when the body tag comes before the declaration", () => {
    const markup = `<body>${declare}`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}<p>${"\ufffd".repeat(6)}</p>`);
    expect(out.improved).toBe(false);
    expect(out.damaged).toBe(true);
  });
});