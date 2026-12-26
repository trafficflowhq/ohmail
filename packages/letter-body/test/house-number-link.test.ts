import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

/** The spaces a letter may carry between a street's name and its house number: unbreakable and narrow unbreakable. */
const JOINED = ["\u00A0", "\u202F"] as const;

const places = (text: string) => contactRuns(text).filter((run) => run.kind === "place");

it("finds an address whose street and house number are joined by an unbreakable or narrow space", () => {
  for (const separator of JOINED) {
    const text = `At: Musterweg${separator}7, 8000 Zürich`;
    expect(
      places(text).map(({ at, text, href }) => [at, text, new URL(href).searchParams.get("query")]),
      separator,
    ).toEqual([[4, `Musterweg${separator}7, 8000 Zürich`, "Musterweg 7, 8000 Zürich"]]);
  }
});

it("leaves an address alone when a line break stands between street and number", () => {
  expect(places("At: Musterweg\n7, 8000 Zürich")).toEqual([]);
});