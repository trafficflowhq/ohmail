import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

const places = (text: string) => contactRuns(text).filter((run) => run.kind === "place");

/** Each address, and the map query it must become: its one special space asked as an ordinary one. */
const ADDRESSES: readonly [string, string][] = [
  ["12\u00a0rue de la Paix, 75002 Paris", "12 rue de la Paix, 75002 Paris"],
  ["Via Roma\u202f5, 6900 Lugano", "Via Roma 5, 6900 Lugano"],
  ["Neue\u00a0Strasse 7, 8000 Zürich", "Neue Strasse 7, 8000 Zürich"],
];

it("keeps the house number with its street when the space is unbreakable", () => {
  for (const [address, query] of ADDRESSES) {
    expect(places(`At: ${address}`).map(({ at, text, href }) => [at, text, new URL(href).searchParams.get("query")]), address).toEqual([
      [4, address, query],
    ]);
  }
});

it("holds the ordinary Rue du Lac control the same way", () => {
  const address = "Rue du Lac 5, 1000 Lausanne";
  expect(places(`At: ${address}`).map(({ at, text, href }) => [at, text, new URL(href).searchParams.get("query")])).toEqual([
    [4, address, address],
  ]);
});
it("does not read the preposition via as a street", () => {
  expect(places("Access via Bahnhofstrasse 7, 8000 Zürich").map((run) => run.text)).toEqual(["Bahnhofstrasse 7, 8000 Zürich"]);
  expect(places("Arrival via platform 3, 8000 Zürich")).toEqual([]);
});
