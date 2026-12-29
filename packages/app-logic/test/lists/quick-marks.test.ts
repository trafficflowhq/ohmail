/* The field above a list finds a letter whichever way the word is written: with or without quotes, an apostrophe, ß. */
import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { foldWords, letterMatches, quickTerms, termsAt } from "../../src/lists/quick-find.js";

const letter = (name: string, subject: string, snippet = ""): EngineMessage =>
  ({
    id: "m1",
    from: { name, address: "a@rossi.example" },
    to: [],
    cc: [],
    subject,
    snippet,
  }) as unknown as EngineMessage;

describe("words in a list's field", () => {
  it.each([
    ["Kingfisher wartet", true],
    ['"Kingfisher wartet"', true],
    ["„Kingfisher“", true],
    ['"Kingf', true],
    ['"Kingfisher" fliegt', false],
    ["sean obrien", true],
    ["O'Brien", true],
    ["o’brien", true],
    ["strasse", true],
    ["Straße", true],
    ["STRASSENBAHN", true],
    ["1234.50", true],
    ["1'234.50", true],
  ])("%s", (typed, found) => {
    const held = letter("Sean O'Brien", "Die Straßenbahn", "Der Kingfisher wartet am Wehr. CHF 1’234.50");
    expect(letterMatches(held, quickTerms(typed))).toBe(found);
  });

  it("finds the Swiss spelling by the German one", () => {
    expect(letterMatches(letter("Ana Be", "Strasse gesperrt"), quickTerms("straße"))).toBe(true);
  });

  it("finds a Greek word whatever stands behind it", () => {
    const held = letter("Ana Be", "«ΚΟΣΜΟΣ»News");
    for (const typed of ["κόσμος", "ΚΟΣΜΟΣ", "κοσμοσ"])
      expect(letterMatches(held, quickTerms(typed))).toBe(true);
  });

  it("leaves the list whole while only a quote stands in the field", () => {
    expect(quickTerms('"')).toEqual([]);
  });
});

describe("where the typed words stand in a row", () => {
  const marked = (drawn: string, typed: string) =>
    termsAt(drawn, quickTerms(typed)).map(([start, end]) => drawn.slice(start, end));
  it.each([
    ["Sean O'Brien", "obrien", ["O'Brien"]],
    ["Sean O’Brien", "O'Brien", ["O’Brien"]],
    ["Die Straße nach Bern", "Straße", ["Straße"]],
    ["Die Strasse nach Bern", "Straße", ["Strasse"]],
    ["Flug nach Zürich", "zurich", ["Zürich"]],
    ["Flug nach Zu\u0308rich", "zürich", ["Zu\u0308rich"]],
    ["Café\u0301 offen", "cafe", ["Café\u0301"]],
    ["«ΚΟΣΜΟΣ»News", "κόσμος", ["ΚΟΣΜΟΣ"]],
    ["\u0130stanbul und \u0130zmir", "izmir", ["\u0130zmir"]],
    ["Rot, rot 🙂 ROT", "rot", ["Rot", "rot", "ROT"]],
    ["Konto 1’111", "111", ["1’11", "111"]],
    ["Das Boot", "zug", []],
  ])("%s, typed %s", (drawn, typed, words) => {
    expect(marked(drawn, typed)).toEqual(words);
  });

  it("marks nothing for no word at all", () => {
    expect(termsAt("Das Boot", [""])).toEqual([]);
  });

  it("reads a drawn text letter by letter as the list reads it whole", () => {
    for (const text of [
      "Sean O'Brien",
      "«ΚΟΣΜΟΣ»News",
      "Die STRAẞE",
      "Zu\u0308rich",
      "Kon\u{FB01}rmation",
      "\u0130zmir",
    ])
      expect([...text].map(foldWords).join("")).toBe(foldWords(text));
  });
});
