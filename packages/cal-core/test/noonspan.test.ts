import { describe, expect, it } from "vitest";
import { derivedRange } from "../src/stored/event-range.js";

/** The end of a row: a noon start in Zurich with the duration under test and nothing else. */
function endFor(value: string, duration: string) {
  return derivedRange({
    start: { kind: "zoned", zone: "Europe/Zurich", value },
    end: null,
    duration,
    rules: [],
    added: [],
    recurrenceId: "",
  })?.endsAt?.toISOString();
}

describe("a day-long appointment across a clock change", () => {
  it("holds until local noon on the next day in autumn", () => {
    expect(endFor("20261024T120000", "P1D")).toBe("2026-10-25T11:00:00.000Z");
  });

  it("holds until local noon on the next day in spring", () => {
    expect(endFor("20260328T120000", "P1D")).toBe("2026-03-29T10:00:00.000Z");
  });

  it("keeps the fixed twenty-four hours for PT24H", () => {
    expect(endFor("20261024T120000", "PT24H")).toBe("2026-10-25T10:00:00.000Z");
  });
});
