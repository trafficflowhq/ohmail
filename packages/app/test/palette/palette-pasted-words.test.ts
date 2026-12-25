import { describe, expect, it } from "vitest";
import { narrow } from "../../src/palette/narrow.js";

const NBSP = "\u00A0";
const NNBSP = "\u202F";

const ROWS = [{ label: "Go to the Ohbox" }, { label: "Open Settings" }] as const;

describe("pasted query words", () => {
  it("splits a pasted query on a nonbreaking space", () => {
    expect(narrow(ROWS, "go" + NBSP + "ohbox")).toEqual([ROWS[0]]);
  });

  it("splits a pasted query on a narrow nonbreaking space", () => {
    expect(narrow(ROWS, "ohbox" + NNBSP + "GO")).toEqual([ROWS[0]]);
  });

  it("splits a pasted query on a tab", () => {
    expect(narrow(ROWS, "go\tohbox")).toEqual([ROWS[0]]);
  });

  it("returns the original array when only whitespace was typed", () => {
    expect(narrow(ROWS, " " + NBSP + NNBSP + "\t ")).toBe(ROWS);
  });

  it("finds nothing when the words do not sit in one label", () => {
    expect(narrow(ROWS, "go settings")).toEqual([]);
  });

  it("takes a repeated ordinary space as one", () => {
    expect(narrow(ROWS, "go  ohbox")).toEqual([ROWS[0]]);
  });

  it("keeps case folding and every-word matching across mixed spaces", () => {
    expect(narrow(ROWS, "OHBOX" + NNBSP + "go")).toEqual([ROWS[0]]);
  });
});
