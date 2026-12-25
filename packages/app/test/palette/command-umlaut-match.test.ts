import { describe, expect, it } from "vitest";
import { narrow } from "../../src/palette/narrow.js";

const PRECOMPOSED = [{ label: "Kalender schließen" }, { label: "Kalender öffnen" }] as const;

const DECOMPOSED = [{ label: "Kalender schließen" }, { label: "Kalender o\u0308ffnen" }] as const;

describe("command umlaut match", () => {
  it("matches a decomposed query against a precomposed label", () => {
    expect(narrow(PRECOMPOSED, "o\u0308ffnen")).toEqual([PRECOMPOSED[1]]);
  });

  it("matches a precomposed query against a decomposed label", () => {
    expect(narrow(DECOMPOSED, "ÖFFNEN")).toEqual([DECOMPOSED[1]]);
  });

  it("matches a tab-separated query against the precomposed spelling", () => {
    expect(narrow(PRECOMPOSED, "ÖFFNEN\tKALENDER")).toEqual([PRECOMPOSED[1]]);
    expect(narrow(PRECOMPOSED, "o\u0308FFNEN\tKALENDER")).toEqual([PRECOMPOSED[1]]);
  });

  it("matches a tab-separated query against the decomposed spelling", () => {
    expect(narrow(DECOMPOSED, "ÖFFNEN\tKALENDER")).toEqual([DECOMPOSED[1]]);
    expect(narrow(DECOMPOSED, "o\u0308FFNEN\tKALENDER")).toEqual([DECOMPOSED[1]]);
  });

  it("still misses a precomposed row when the umlaut is typed as none", () => {
    expect(narrow(PRECOMPOSED, "offnen")).toEqual([]);
  });

  it("returns the same array when only whitespace was typed", () => {
    expect(narrow(PRECOMPOSED, " \t ")).toBe(PRECOMPOSED);
  });
});
