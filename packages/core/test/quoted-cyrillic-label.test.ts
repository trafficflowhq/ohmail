import { describe, expect, it } from "vitest";
import { readText, type Decode, type Supports } from "../src/mime-reading.js";

/**
 * A meta's Content-Type can wrap the charset label in apostrophes. The content attribute's parser
 * reads the label only in double quotes or bare, so the declaration is missed and the greeting is
 * lost to replacement signs.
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

describe("the charset wrapped in apostrophes inside a meta's content", () => {
  it("reads the greeting whole when both apostrophes stand around the label", () => {
    const tag = `<meta http-equiv="Content-Type" content="text/html; charset='windows-1251'">`;
    const out = read(tag);
    expect(out.text).toBe(`${tag}Привет`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("keeps the six replacement signs when the closing apostrophe is gone", () => {
    const tag = `<meta http-equiv="Content-Type" content="text/html; charset='windows-1251">`;
    const out = read(tag);
    expect(out.text).not.toContain("Привет");
    expect(out.text.split("\ufffd").length - 1).toBe(6);
    expect(out.improved).toBe(false);
    expect(out.damaged).toBe(true);
  });
});