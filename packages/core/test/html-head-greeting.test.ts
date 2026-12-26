import { describe, expect, it } from "vitest";
import { readText, type Decode, type Supports } from "../src/mime-reading.js";

/**
 * A page may open with the doctype, the html tag and the head tag before the meta that declares
 * its charset; the greeting behind that meta must then be read whole. Any other tag before the
 * meta stands in the way and keeps the gaps.
 */
const decode: Decode = (bytes, charset) => new TextDecoder(charset).decode(bytes);
const supports: Supports = (label) => label.toLowerCase() === "windows-1251";

/** The greeting "Привет" as its six bytes in the windows-1251 table. */
const greeting = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);

const part = { contentType: "text/html", label: undefined } as const;

/** Markup before the greeting's bytes, read the way the parser asks a second reading. */
const read = (markup: string) => {
  const bytes = Buffer.concat([Buffer.from(markup, "latin1"), greeting]);
  return readText(bytes, bytes.toString(), part, { cut: false, decode, supports });
};

describe("the charset declared behind the opening tags of a page", () => {
  it("reads the greeting whole behind the small html and head tags", () => {
    const markup = `<html><head><meta charset=windows-1251>`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}Привет`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("reads the greeting whole behind the doctype and the spaced tags", () => {
    const markup = `<!DOCTYPE html>\r\n<HTML> <HEAD><meta charset=windows-1251>`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}Привет`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("keeps the six replacement signs when a paragraph stands before the meta", () => {
    const markup = `<html><head><p><meta charset=windows-1251>`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}${"\ufffd".repeat(6)}`);
    expect(out.improved).toBe(false);
    expect(out.damaged).toBe(true);
  });
});