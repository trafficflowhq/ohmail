import { describe, expect, it } from "vitest";
import { readText, type Decode, type Supports } from "../src/mime-reading.js";

/**
 * A browser compatibility tag opens the page and declares nothing; it must step past so the
 * charset declaration behind it still reads.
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

describe("compatibility tag before the declaration", () => {
  it("reads the greeting behind an X-UA-Compatible tag", () => {
    const markup = `<meta http-equiv="X-UA-Compatible" content="IE=edge">${declare}`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}<p>Привет</p>`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("keeps the six replacement signs when a refresh tag comes first", () => {
    const markup = `<meta http-equiv="refresh" content="0">${declare}`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}<p>${"\ufffd".repeat(6)}</p>`);
    expect(out.improved).toBe(false);
    expect(out.damaged).toBe(true);
  });
});