import { describe, expect, it } from "vitest";
import { readText, type Decode, type Supports } from "../src/mime-reading.js";

const decode: Decode = (bytes, charset) => new TextDecoder(charset).decode(bytes);
const supports: Supports = (label) => label === "windows-1251";

/** The greeting "Привет" as its six bytes in the windows-1251 table. */
const greeting = Buffer.from("cff0e8e2e5f2", "hex");

const part = { contentType: "text/html", label: undefined } as const;
const opts = { cut: false, decode, supports } as const;

/** One tag with the greeting's bytes after it, read the way the parser asks a second reading. */
const read = (tag: string) => {
  const bytes = Buffer.concat([Buffer.from(tag, "latin1"), greeting]);
  return readText(bytes, bytes.toString(), part, opts);
};

describe("a compact meta tag whose bare charset ends at the closing slash", () => {
  it("reads the greeting when the slash touches the charset", () => {
    const tag = `<meta charset=windows-1251/>`;
    const out = read(tag);
    expect(out.text).toBe(`${tag}Привет`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("reads the greeting with one space before the slash", () => {
    const tag = `<meta charset=windows-1251 />`;
    const out = read(tag);
    expect(out.text).toBe(`${tag}Привет`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("keeps a quoted charset untouched, slash and all", () => {
    const tag = `<meta charset="windows-1251/">`;
    const bytes = Buffer.concat([Buffer.from(tag, "latin1"), greeting]);
    const out = readText(bytes, bytes.toString(), part, opts);
    expect(out.text).toBe(bytes.toString());
    expect(out.improved).toBe(false);
    expect(out.damaged).toBe(true);
  });
});