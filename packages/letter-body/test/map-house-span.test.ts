import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

const places = (text: string) => contactRuns(text).filter((run) => run.kind === "place");

/** House numbers as a span: the whole span reaches the maps, as one number does. */
const spans = [
  "12–14 rue des Lilas, 75001 Paris",
  "12-14 rue des Lilas, 75001 Paris",
  "Musterweg 12–14, 8000 Zürich",
];

for (const text of spans) {
  it(`asks the maps for the whole house-number span: ${text}`, () => {
    const runs = places(text);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.at).toBe(0);
    expect(runs[0]!.text).toBe(text);
    expect(new URL(runs[0]!.href).searchParams.get("query")).toBe(text);
  });
}

it("keeps a single house number whole as before", () => {
  const text = "12 rue des Lilas, 75001 Paris";
  const runs = places(text);
  expect(runs).toHaveLength(1);
  expect(runs[0]!.at).toBe(0);
  expect(runs[0]!.text).toBe(text);
  expect(new URL(runs[0]!.href).searchParams.get("query")).toBe(text);
});