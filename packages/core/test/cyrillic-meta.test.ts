import { describe, expect, it } from "vitest";
import { readText, type Decode, type Supports } from "../src/mime-reading.js";

/**
 * A meta tag whose content parameter quotes the charset token: the label still names the table,
 * only the quotes are extra, and the bytes hold the same word either way.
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

describe("a charset a meta tag declares in its Content-Type content", () => {
  it("accepts a double-quoted charset token and reads the greeting whole", () => {
    const tag = `<meta content='text/html; charset="windows-1251"' http-equiv=Content-Type>`;
    const out = read(tag);
    expect(out.text).toBe(`${tag}Привет`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("still accepts the bare charset token", () => {
    const tag = `<meta content='text/html; charset=windows-1251' http-equiv=Content-Type>`;
    const out = read(tag);
    expect(out.text).toBe(`${tag}Привет`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("leaves an unmatched quote's bytes damaged", () => {
    const tag = `<meta content='text/html; charset="windows-1251' http-equiv=Content-Type>`;
    const out = read(tag);
    expect(out.text).not.toContain("Привет");
    expect(out.improved).toBe(false);
    expect(out.damaged).toBe(true);
  });

  it("leaves bytes damaged when the tag is a refresh, not a Content-Type", () => {
    const tag = `<meta content='text/html; charset=windows-1251' http-equiv=refresh>`;
    const out = read(tag);
    expect(out.text).not.toContain("Привет");
    expect(out.improved).toBe(false);
    expect(out.damaged).toBe(true);
  });
});