/** A complete page that a proxy has prefixed before the byte-order mark: the mark and JSON blanks ahead of it go, nothing else does. */
import { describe, expect, it } from "vitest";
import { jsonOf } from "../src/json-answers.js";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const PAGE = JSON.stringify({ value: [{ id: "a", subject: "Café\uFEFFNord" }] });

describe("a page with a prefix before the byte order mark", () => {
  it("reads a page prefixed with a line break and one mark", () => {
    expect(jsonOf(encode(`\r\n\uFEFF${PAGE}`))).toEqual(JSON.parse(PAGE));
  });

  it("reads a page prefixed with two marks", () => {
    expect(jsonOf(encode(`\uFEFF\uFEFF${PAGE}`))).toEqual(JSON.parse(PAGE));
  });

  it("refuses an incomplete page that carries one initial mark", () => {
    const cut = `\uFEFF${PAGE}`.slice(0, -1);
    expect(jsonOf(encode(cut))).toBeNull();
  });
});
