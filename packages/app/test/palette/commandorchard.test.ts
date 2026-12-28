import { describe, expect, it } from "vitest";
import searchEn from "../../messages/search.en.json" with { type: "json" };
import searchDe from "../../messages/search.de.json" with { type: "json" };
import { narrow } from "../../src/palette/narrow.js";

/** The rail's places, labelled by the shortcuts catalogue as the palette offers them. */
const rowsOf = (catalog: typeof searchEn) => [
  { label: catalog.shortcuts.goOhbox },
  { label: catalog.shortcuts.goScreener },
];

describe("command palette with no match", () => {
  it("says no matching command for a word no label holds, in English", () => {
    expect(narrow(rowsOf(searchEn), "theme")).toEqual([]);
    expect(searchEn.palette.empty).toBe("No matching command. Try another word.");
  });

  it("says no matching command for a word no label holds, in German", () => {
    expect(narrow(rowsOf(searchDe), "erscheinungsbild")).toEqual([]);
    expect(searchDe.palette.empty).toBe("Kein passender Befehl. Probier ein anderes Wort.");
  });

  it("still finds only the Ohbox row for ohbox, in English", () => {
    expect(narrow(rowsOf(searchEn), "ohbox")).toEqual([{ label: searchEn.shortcuts.goOhbox }]);
  });

  it("still finds only the Ohbox row for ohbox, in German", () => {
    expect(narrow(rowsOf(searchDe), "ohbox")).toEqual([{ label: searchDe.shortcuts.goOhbox }]);
  });
});
