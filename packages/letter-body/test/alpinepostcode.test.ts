import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

const places = (text: string) => contactRuns(text).filter((run) => run.kind === "place");

it("finds a country-prefixed postcode that also looks like a year", () => {
  for (const address of ["2000 Neuchâtel", "1950 Sion"].map((town) => `Rue du Lac 4, CH${"-"}${town}`)) {
    expect(places(address).map(({ at, text, href }) => [at, text, new URL(href).searchParams.get("query")])).toEqual([
      [0, address, address],
    ]);
  }
});

it("still leaves a year before a word alone", () => {
  expect(places("Festplatz 1, 2026 Winterfest")).toEqual([]);
});
