import { describe, expect, it } from "vitest";
import { candidateSections } from "../src/mime-sections.js";
import type { MimeStructure } from "../src/types.js";

const leaf = (o: { type?: string; filename?: string; paramName?: string } = {}): MimeStructure => ({
  type: o.type ?? "text/plain",
  encoding: "base64",
  params: o.paramName === undefined ? {} : { name: o.paramName },
  id: null,
  disposition: o.filename === undefined ? null : { type: "attachment", params: { filename: o.filename } },
  size: 1024,
  children: [],
});

/** multipart/mixed whose first part is a text/plain, then the parts under test. */
const tree = (...parts: MimeStructure[]): MimeStructure => ({
  type: "multipart/mixed",
  encoding: null,
  params: {},
  id: null,
  disposition: null,
  size: null,
  children: [leaf(), ...parts],
});

const row = { partId: "9", contentType: "application/pdf", filename: "Café.pdf" };

describe("recovery when the filename is blank and the accent is spelled differently", () => {
  it("a spaces-only disposition filename falls back to the decomposed params.name", () => {
    const pdf = leaf({ type: "application/pdf", filename: "   ", paramName: "Cafe\u0301.pdf" });
    expect(candidateSections(tree(pdf), row)).toEqual(["2"]);
  });

  it("recovered files come after the exact ones, each bucket in document order", () => {
    const spaces = leaf({ type: "application/pdf", filename: "   ", paramName: "Cafe\u0301.pdf" });
    const decomposed = leaf({ type: "application/pdf", filename: "Cafe\u0301.pdf" });
    const empty = leaf({ type: "application/pdf", filename: "", paramName: "Café.pdf" });
    const exact = leaf({ type: "application/pdf", filename: "Café.pdf" });
    const other = leaf({ type: "application/pdf", filename: "other.pdf", paramName: "Café.pdf" });
    expect(candidateSections(tree(spaces, decomposed, empty, exact, other), row)).toEqual(["5", "4", "3", "2"]);
  });

  it("without a file the row's name spells the same, nothing is recovered", () => {
    const other = leaf({ type: "application/pdf", filename: "other.pdf", paramName: "Café.pdf" });
    expect(candidateSections(tree(other), row)).toEqual([]);
  });
});