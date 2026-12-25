import { describe, expect, it } from "vitest";
import { readText, type Decode, type Supports } from "../src/mime-reading.js";

/**
 * A data attribute holds a comparison before the charset: the tag ends only at the closing angle
 * bracket that stands outside the quotes, or the real declaration is cut in half at the comparison
 * and the greeting is lost to replacement signs.
 */
const decode: Decode = (bytes, charset) => new TextDecoder(charset).decode(bytes);
const supports: Supports = (label) => label.toLowerCase() === "windows-1251";

/** The greeting "Привет" as its six bytes in the windows-1251 table. */
const greeting = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);

const part = { contentType: "text/html", label: undefined } as const;

/** One tag with the greeting's bytes after it, read the way the parser asks a second reading. */
const read = (tag: string) => {
  const bytes = Buffer.concat([Buffer.from(tag, "latin1"), greeting]);
  return readText(bytes, bytes.toString(), part, { cut: false, decode, supports });
};

describe("a comparison inside an attribute before the charset", () => {
  it("reads the greeting whole when the quotes hide the comparison's angle bracket", () => {
    const tag = `<meta data-x="a>b" charset="windows-1251">`;
    const out = read(tag);
    expect(out.text).toBe(`${tag}Привет`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("keeps the six replacement signs when the quotes hide the whole declaration", () => {
    const tag = `<meta data-x='a>b charset=windows-1251'>`;
    const out = read(tag);
    expect(out.text).not.toContain("Привет");
    expect(out.text.split("\ufffd").length - 1).toBe(6);
    expect(out.improved).toBe(false);
    expect(out.damaged).toBe(true);
  });
});