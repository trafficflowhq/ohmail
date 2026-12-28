import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

const places = (text: string) => contactRuns(text).filter((run) => run.kind === "place");

const line = (house: string) => `Hauptstraße ${house}, 10115 Berlin`;

for (const house of ["12B", "12 A", "12a"] as const) {
  it(`links the map for Hauptstraße ${house}, 10115 Berlin`, () => {
    const text = line(house);
    const runs = places(text);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.at).toBe(0);
    expect(runs[0]!.text).toBe(text);
    expect(new URL(runs[0]!.href).searchParams.get("query")).toBe(text);
  });
}

it("leaves a two-letter house suffix plain", () => {
  expect(places(line("12AB"))).toEqual([]);
});