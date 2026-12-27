import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

const places = (text: string) => contactRuns(text).filter((run) => run.kind === "place");

/** Whole addresses of both kinds, every accent as a letter and a mark of its own. */
const splitAddresses = ["René-Meyerweg 4, 8000 Zürich", "12 rue de la Forêt, 75001 Paris"].map((address) =>
  address.normalize("NFD"),
);

for (const text of splitAddresses) {
  it(`asks the maps for the whole address when its marks are separate: ${text}`, () => {
    const runs = places(text);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.at).toBe(0);
    expect(runs[0]!.text).toBe(text);
    expect(new URL(runs[0]!.href).searchParams.get("query")).toBe(text);
  });
}

it("asks the maps for the whole Swiss address as it is usually written", () => {
  const text = "René-Meyerweg 4, 8000 Zürich";
  const runs = places(text);
  expect(runs).toHaveLength(1);
  expect(runs[0]!.at).toBe(0);
  expect(runs[0]!.text).toBe(text);
  expect(new URL(runs[0]!.href).searchParams.get("query")).toBe(text);
});