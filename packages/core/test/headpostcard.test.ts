import { describe, expect, it } from "vitest";
import { readText, type Decode, type Supports } from "../src/mime-reading.js";

/**
 * A build tool may leave `<!-- built -->` between the head tag and the meta. The meta behind it
 * still declares the part's charset; a comment that holds only a look-alike meta declares nothing.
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

describe("a comment before the meta in the opening", () => {
  it("reads the greeting whole behind a build comment before the meta", () => {
    const markup = `<html><head><!-- built --><meta charset=windows-1251>`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}<p>Привет</p>`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("keeps the six replacement signs when the comment only holds a look-alike meta", () => {
    const markup = `<!-- <meta charset=windows-1251> -->`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}<p>${"\ufffd".repeat(6)}</p>`);
    expect(out.improved).toBe(false);
    expect(out.damaged).toBe(true);
  });
});