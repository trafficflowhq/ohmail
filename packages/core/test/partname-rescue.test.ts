import { describe, expect, it } from "vitest";
import { candidateSections } from "../src/mime-sections.js";
import type { MimeStructure } from "../src/types.js";

const node = (type: string, opts: { name?: string; children?: MimeStructure[] } = {}): MimeStructure => ({
  type,
  encoding: opts.children === undefined ? "base64" : null,
  params: {},
  id: null,
  disposition: opts.name === undefined ? null : { type: "attachment", params: { filename: opts.name } },
  size: opts.children === undefined ? 1024 : null,
  children: opts.children ?? [],
});

/** multipart/mixed with text/plain then application/pdf named invoice.pdf via params.name. */
const treeWith = (part2: MimeStructure): MimeStructure =>
  node("multipart/mixed", { children: [node("text/plain"), part2] });

const row = { partId: "9", contentType: "application/pdf", filename: "invoice.pdf" };

describe("a blank disposition filename does not hide the file", () => {
  it("an empty disposition filename falls back to the part's own name", () => {
    const part = { ...node("application/pdf", { name: "" }), params: { name: "invoice.pdf" } };
    expect(candidateSections(treeWith(part), row)).toEqual(["2"]);
  });

  it("a spaces-only disposition filename falls back to the part's own name", () => {
    const part = { ...node("application/pdf", { name: "   " }), params: { name: "invoice.pdf" } };
    expect(candidateSections(treeWith(part), row)).toEqual(["2"]);
  });

  it("the fallback comes after the ordinary candidates, in document order", () => {
    const blank = { ...node("application/pdf", { name: "" }), params: { name: "invoice.pdf" } };
    const plain = node("application/pdf", { name: "invoice.pdf" });
    expect(candidateSections(treeWith2(blank, plain), row)).toEqual(["3", "2"]);
  });

  it("a nonblank disposition filename is never overridden by the part's own name", () => {
    const other = { ...node("application/pdf", { name: "other.pdf" }), params: { name: "invoice.pdf" } };
    const plain = node("application/pdf", { name: "invoice.pdf" });
    expect(candidateSections(treeWith2(other, plain), row)).toEqual(["3"]);
  });
});

const treeWith2 = (a: MimeStructure, b: MimeStructure): MimeStructure =>
  node("multipart/mixed", { children: [node("text/plain"), a, b] });