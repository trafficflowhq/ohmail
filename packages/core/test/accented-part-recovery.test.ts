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

const treeWith = (part2: MimeStructure): MimeStructure =>
  node("multipart/mixed", { children: [node("text/plain"), part2] });

const treeWith2 = (a: MimeStructure, b: MimeStructure): MimeStructure =>
  node("multipart/mixed", { children: [node("text/plain"), a, b] });

const row = { partId: "9", contentType: "application/pdf", filename: "Café.pdf" };

describe("the server spells the same accent in two characters", () => {
  it("a decomposed name in the tree matches the row's composed name", () => {
    const part = node("application/pdf", { name: "Cafe\u0301.pdf" });
    expect(candidateSections(treeWith(part), row)).toEqual(["2"]);
  });

  it("the composed name keeps its place first, the decomposed one is appended", () => {
    const decomposed = node("application/pdf", { name: "Cafe\u0301.pdf" });
    const composed = node("application/pdf", { name: "Café.pdf" });
    expect(candidateSections(treeWith2(decomposed, composed), row)).toEqual(["3", "2"]);
  });

  it("a name without the accent is never matched to the accented row", () => {
    const part = node("application/pdf", { name: "Cafe.pdf" });
    expect(candidateSections(treeWith(part), row)).toEqual([]);
  });
});