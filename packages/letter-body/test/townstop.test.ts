import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

const places = (text: string) => contactRuns(text).filter((run) => run.kind === "place");

it("ends the town before a word that follows a full stop", () => {
  const cases = [
    ["Musterweg 7, 6300 Zug. Morgen um acht", "Musterweg 7, 6300 Zug"],
    ["Musterweg 7, 3011 Bern. Bitte klingeln", "Musterweg 7, 3011 Bern"],
  ] as const;
  for (const [text, written] of cases) {
    const found = places(text);
    expect(found.map(({ at, text }) => [at, text]), text).toEqual([[0, written]]);
    expect(new URL(found[0]!.href).searchParams.get("query"), text).toBe(written);
  }
});

it("keeps a dotted town prefix in the address", () => {
  for (const text of ["Musterweg 7, 9000 St. Gallen", "Musterweg 7, 7536 Sta. Maria"]) {
    expect(places(text).map(({ text }) => text)).toEqual([text]);
    expect(new URL(places(text)[0]!.href).searchParams.get("query")).toBe(text);
  }
});