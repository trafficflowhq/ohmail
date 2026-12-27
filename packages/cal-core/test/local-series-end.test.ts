import { describe, expect, it } from "vitest";
import { derivedRange } from "../src/stored/event-range.js";

/** The end of a weekly series: a zoned start, the stated duration and one UNTIL rule. */
function endFor(zone: string, value: string, duration: string, until: string) {
  return derivedRange({
    start: { kind: "zoned", zone, value },
    end: null,
    duration,
    rules: [`FREQ=WEEKLY;UNTIL=${until}`],
    added: [],
    recurrenceId: "",
  })?.endsAt?.toISOString();
}

describe("the last end of a weekly series whose UNTIL names no zone", () => {
  it("holds a Zurich noon across the autumn clock change", () => {
    expect(endFor("Europe/Zurich", "20261017T120000", `P${1}D`, "20261024T120000")).toBe(
      "2026-10-25T11:00:00.000Z",
    );
  });

  it("keeps a Los Angeles morning in its own zone", () => {
    expect(endFor("America/Los_Angeles", "20261207T090000", `PT${1}H`, "20261214T090000")).toBe(
      "2026-12-14T18:00:00.000Z",
    );
  });

  it("ends the same where the cutoff is written as an instant", () => {
    expect(endFor("America/Los_Angeles", "20261207T090000", `PT${1}H`, "20261214T170000Z")).toBe(
      "2026-12-14T18:00:00.000Z",
    );
  });
});
