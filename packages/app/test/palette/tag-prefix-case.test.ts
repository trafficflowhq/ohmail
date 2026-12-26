import { describe, expect, it } from "vitest";
import { narrow } from "../../src/palette/narrow.js";

const GREEK = [{ label: "Tag: ΚΟΣΜΟΣ…" }, { label: "Tag: ΠΑΣΧΑ…" }] as const;

const UMLAUT = [{ label: "Tag: Straße öffnen…" }] as const;

describe("tag prefix typed in capitals", () => {
  it("finds the tag whose word starts with a capital prefix", () => {
    expect(narrow(GREEK, "ΚΟΣ")).toEqual([GREEK[0]]);
  });

  it("keeps every typed word as a requirement", () => {
    expect(narrow(GREEK, "Tag ΠΑΣ")).toEqual([GREEK[1]]);
  });

  it("still finds the complete word", () => {
    expect(narrow(GREEK, "ΚΟΣΜΟΣ")).toEqual([GREEK[0]]);
  });

  it("matches ss and a decomposed umlaut in the same query", () => {
    expect(narrow(UMLAUT, "STRASSE o\u0308ffnen")).toEqual([UMLAUT[0]]);
  });

  it("still misses the row the query does not spell", () => {
    expect(narrow(UMLAUT, "offnen")).toEqual([]);
  });
});
