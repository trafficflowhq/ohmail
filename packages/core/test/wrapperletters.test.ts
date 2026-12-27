import { describe, expect, it } from "vitest";
import { readText, type Decode, type Supports } from "../src/mime-reading.js";

/**
 * The html and head openers may carry attributes, and a quoted `>` inside such an attribute is no
 * end of the tag: the meta behind them must still be found. A different tag before the meta still
 * stands in the way and keeps the gaps.
 */
const decode: Decode = (bytes, charset) => new TextDecoder(charset).decode(bytes);
const supports: Supports = (label) => label.toLowerCase() === "windows-1251";

/** The greeting "Привет" as its six bytes in the windows-1251 table. */
const greeting = Buffer.from("cff0e8e2e5f2", "hex");

const part = { contentType: "text/html", label: undefined } as const;

/** Markup before the greeting's bytes, read the way the parser asks a second reading. */
const read = (markup: string) => {
  const bytes = Buffer.concat([Buffer.from(markup, "latin1"), greeting]);
  return readText(bytes, bytes.toString(), part, { cut: false, decode, supports });
};

describe("the opening tags with their attributes", () => {
  it("reads the greeting whole behind a language attribute on the html tag", () => {
    const markup = `<html lang="ru"><head><meta charset=windows-1251>`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}Привет`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("reads the greeting whole when a head attribute holds a quoted greater-than", () => {
    const markup = `<html><head profile="a>b"><meta charset=windows-1251>`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}Привет`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("keeps the six replacement signs when a body stands before the meta", () => {
    const markup = `<html lang="ru"><body><meta charset=windows-1251>`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}${"\ufffd".repeat(6)}`);
    expect(out.improved).toBe(false);
    expect(out.damaged).toBe(true);
  });
});