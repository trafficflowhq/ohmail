import { describe, expect, it } from "vitest";
import { readText, type Decode, type Supports } from "../src/mime-reading.js";

/**
 * A doctype may open the page behind a build comment, and it may name a public or a system text with
 * one or two quoted identifiers. The charset in the opening still declares the part's charset behind
 * either. A meta only after the body tag stays out of the opening.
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

describe("a doctype before the opening", () => {
  it("reads the greeting whole behind a doctype after a build comment", () => {
    const markup = `<!-- built --><!DOCTYPE html><html><head><meta charset=windows-1251>`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}<p>Привет</p>`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("reads the greeting whole behind a doctype with a public identifier", () => {
    const markup = `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN"><html><head><meta charset=windows-1251>`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}<p>Привет</p>`);
    expect(out.improved).toBe(true);
    expect(out.damaged).toBe(false);
  });

  it("keeps the six replacement signs when the meta stands after the body tag", () => {
    const markup = `<!DOCTYPE html><body><meta charset=windows-1251>`;
    const out = read(markup);
    expect(out.text).toBe(`${markup}<p>${"\ufffd".repeat(6)}</p>`);
    expect(out.improved).toBe(false);
    expect(out.damaged).toBe(true);
  });
});