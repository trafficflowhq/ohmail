import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

/** The single gap a letter may carry after the abbreviation, before the town. */
const GAPS = ["\u00A0", "\u202F"] as const;

const places = (text: string) => contactRuns(text).filter((run) => run.kind === "place");
const shown = (run: { at: number; text: string; href: string } | undefined) =>
  run === undefined ? undefined : [run.at, run.text, new URL(run.href).searchParams.get("query")];

it("reads the town across an unbreakable or narrow gap after the abbreviation", () => {
  for (const gap of GAPS) {
    const text = `Rosenbergstrasse 1, 9000 St.${gap}Gallen`;
    const found = places(text);
    expect(found, gap).toHaveLength(1);
    expect(shown(found[0]), gap).toEqual([0, text, "Rosenbergstrasse 1, 9000 St. Gallen"]);
  }
});

it("reads an address whose gap after the comma is unbreakable, beside the plain control", () => {
  const held = "Marktgasse 1,\u00a03011 Bern";
  const plain = "Rosenbergstrasse 1, 9000 St. Gallen";
  const one = places(held);
  expect(one).toHaveLength(1);
  expect(shown(one[0])).toEqual([0, held, "Marktgasse 1, 3011 Bern"]);
  const two = places(plain);
  expect(two).toHaveLength(1);
  expect(shown(two[0])).toEqual([0, plain, "Rosenbergstrasse 1, 9000 St. Gallen"]);
});