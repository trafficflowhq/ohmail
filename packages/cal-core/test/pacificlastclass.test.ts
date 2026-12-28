import { describe, expect, it } from "vitest";
import { derivedRange } from "../src/stored/event-range.js";

/** The last end of a weekly Los Angeles series whose UNTIL names a day or an instant. */
function endFor(until: string) {
  return derivedRange({
    start: { kind: "zoned", zone: "America/Los_Angeles", value: "20260701T210000" },
    end: null,
    duration: `PT${1}H`,
    rules: [`FREQ=WEEKLY;UNTIL=${until}`],
    added: [],
    recurrenceId: "",
  })?.endsAt?.toISOString();
}

describe("a weekly series ending on a calendar date", () => {
  it("keeps a late local class in range when the cutoff is a whole day", () => {
    expect(endFor("20260715")).toBe("2026-07-16T08:00:00.000Z");
  });

  it("ends the same when the cutoff is written as an instant", () => {
    expect(endFor("20260716T040000Z")).toBe("2026-07-16T05:00:00.000Z");
  });
});
