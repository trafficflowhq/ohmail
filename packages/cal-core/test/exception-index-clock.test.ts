import { describe, expect, it } from "vitest";
import { derivedRange } from "../src/stored/event-range.js";

/** The range of a row whose only feature is the occurrence key under test. */
function rangeFor(recurrenceId: string) {
  return derivedRange({
    start: { kind: "instant", value: "20261227T100000Z" },
    end: null,
    duration: null,
    rules: [],
    added: [],
    recurrenceId,
  });
}

describe("the occurrence key of an exception row", () => {
  it("reads a zone name that carries a bar", () => {
    const range = rangeFor("Studio|East|20261226T0915|false");
    expect(range?.occurrenceAt?.toISOString()).toBe("2026-12-26T09:15:00.000Z");
  });

  it("reads a zone name split around the clock by a bar", () => {
    const range = rangeFor("Studio|20260101T0000|East|20261226T0915|false");
    expect(range?.occurrenceAt?.toISOString()).toBe("2026-12-26T09:15:00.000Z");
  });

  it("keeps the same December moment for a plain zone name", () => {
    const range = rangeFor("Studio|20261226T0915|false");
    expect(range?.occurrenceAt?.toISOString()).toBe("2026-12-26T09:15:00.000Z");
  });
});
