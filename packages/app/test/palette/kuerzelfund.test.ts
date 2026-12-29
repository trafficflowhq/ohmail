import { describe, expect, it } from "vitest";
import { narrow } from "../../src/palette/narrow.js";

const PROBE = [
  { label: "Tastaturkürzel" },
  { label: "Zu „Später“" },
  { label: "Tag: Büro …" },
  { label: "Tag: Gespräche …" },
  { label: "Tag: Köln …" },
  { label: "Tag: Buch …" },
] as const;

const EXTRA = [{ label: "Tag: Buch …" }, { label: "Tag: Büro …" }, { label: "Tag: Büro Köln …" }] as const;

describe("German words typed without umlauts", () => {
  it("tastaturkuerzel finds the shortcut label", () => {
    expect(narrow(PROBE, "TASTATURKUERZEL")).toEqual([PROBE[0]]);
  });

  it("spaeter, buero tag, gespraeche and koeln return just their row", () => {
    expect(narrow(PROBE, "spaeter")).toEqual([PROBE[1]]);
    expect(narrow(PROBE, "buero tag")).toEqual([PROBE[2]]);
    expect(narrow(PROBE, "gespraeche")).toEqual([PROBE[3]]);
    expect(narrow(PROBE, "koeln")).toEqual([PROBE[4]]);
  });

  it("bu still returns only the Buch row, and bu koeln misses the Büro-Köln row", () => {
    expect(narrow(EXTRA, "Bu")).toEqual([{ label: "Tag: Buch …" }]);
    expect(narrow(EXTRA, "bu koeln")).toEqual([]);
  });

  it("euer finds the tax tag and not a word that only spells an umlaut out", () => {
    const rows = [{ label: "Tag: Bäuerin …" }, { label: "Tag: Steuer …" }];
    expect(narrow(rows, "euer")).toEqual([rows[1]]);
  });
});
