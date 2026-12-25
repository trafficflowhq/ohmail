import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

/** The spaces a letter may carry after a postcode: plain, unbreakable, narrow unbreakable. */
const SEPARATORS = [" ", "\u00A0", "\u202F"] as const;
const ADDRESS = "Seestrasse 2, 8000";
const TOWN_NAME = "Zürich";

const places = (text: string) => contactRuns(text).filter((run) => run.kind === "place");

it("finds an address whose postcode ends in an unbreakable or narrow space", () => {
  for (const separator of SEPARATORS) {
    const text = `At: ${ADDRESS}${separator}${TOWN_NAME}`;
    expect(places(text).map(({ at, text, href }) => [at, text, new URL(href).searchParams.get("query")]), separator).toEqual([
      [4, `${ADDRESS}${separator}${TOWN_NAME}`, `${ADDRESS} ${TOWN_NAME}`],
    ]);
  }
});

it("leaves a year and a lone postcode alone, whatever space follows", () => {
  for (const separator of SEPARATORS)
    expect(places(`Wir treffen uns am Festplatz 1, 2026${separator}Winterfest`).map(({ text }) => text), separator).toEqual([]);
  expect(places(`Seestrasse 2, 8000\nZürich`)).toEqual([]);
  expect(places(`8000 Zürich`)).toEqual([]);
});