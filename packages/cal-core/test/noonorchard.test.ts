import { describe, expect, it } from "vitest";
import { derivedRange } from "../src/stored/event-range.js";

/** The end of a row: the start, the duration, the rules and the added dates under test. */
function endFor(start: string, duration: string, rules: string[], added: readonly string[]) {
  return derivedRange({
    start: { kind: "zoned", zone: "Europe/Zurich", value: start },
    end: null,
    duration,
    rules,
    added: added.map((value) => ({ kind: "zoned", zone: "Europe/Zurich", value })),
    recurrenceId: "",
  })?.endsAt?.toISOString();
}

describe("the last occurrence of a day-long meeting keeps local time", () => {
  it("holds the wall clock of the counted start in autumn", () => {
    expect(endFor("20261017T120000", "P1D", [`FREQ=WEEKLY;COUNT=${2}`], [])).toBe("2026-10-25T11:00:00.000Z");
  });

  it("holds the wall clock when the series ends by a moment in UTC", () => {
    expect(endFor("20261017T120000", "P1D", ["FREQ=WEEKLY;UNTIL=20261024T100000Z"], [])).toBe(
      "2026-10-25T11:00:00.000Z",
    );
  });

  it("keeps the fixed hours for an exact length in autumn", () => {
    expect(endFor("20261017T120000", "PT24H", [`FREQ=WEEKLY;COUNT=${2}`], [])).toBe(
      "2026-10-25T10:00:00.000Z",
    );
  });

  it("holds the wall clock of the added date in spring", () => {
    expect(endFor("20260321T120000", "P1D", [], ["20260328T120000"])).toBe("2026-03-29T10:00:00.000Z");
  });
});
