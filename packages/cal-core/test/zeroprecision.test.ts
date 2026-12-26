/** Fraction tails that hold nothing but zeros read as the same instants; nonzero fractions stay unread. */
import { describe, expect, it } from "vitest";
import { timeOf, timeProperty } from "../src/ical/values.js";
import type { Property } from "../src/ical/component.js";

const prop = (value: string): Property => ({ name: "DTSTART", params: [], value });

describe("whole-second dates written with any number of zero digits", () => {
  it("reads one, six and seven zero digits after the point as whole-hour instants", () => {
    expect(timeOf(prop("20260101T100000.0Z"))).toEqual({
      kind: "instant",
      epochMs: Date.UTC(2026, 0, 1, 10),
    });
    expect(timeOf(prop("20260101T100000.000000Z"))).toEqual({
      kind: "instant",
      epochMs: Date.UTC(2026, 0, 1, 10),
    });
    expect(timeOf(prop("20260101T100000.0000000Z"))).toEqual({
      kind: "instant",
      epochMs: Date.UTC(2026, 0, 1, 10),
    });
  });

  it("refuses a fraction with a nonzero digit rather than rounding it", () => {
    expect(timeOf(prop("20260101T100000.000001Z"))).toBeNull();
  });

  it("writes a read instant back to whole seconds", () => {
    const read = timeOf(prop("20260101T100000.000000Z"));
    expect(read).not.toBeNull();
    expect(timeProperty("DTSTART", read!)).toEqual({
      name: "DTSTART",
      params: [],
      value: "20260101T100000Z",
    });
  });
});
