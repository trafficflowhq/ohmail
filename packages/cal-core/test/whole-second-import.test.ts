/** Date-times exported with a literal .000 after the seconds read as the same instants. */
import { describe, expect, it } from "vitest";
import { timeOf, timesOf } from "../src/ical/values.js";
import type { Property } from "../src/ical/component.js";

const prop = (value: string): Property => ({ name: "DTSTART", params: [], value });

describe("meeting times exported with zero milliseconds", () => {
  it("reads a start and end written with .000 as instants at the whole hour", () => {
    const start = timeOf(prop("20260101T100000.000Z"));
    const end = timeOf({ name: "DTEND", params: [], value: "20260101T110000.000Z" });
    expect(start).toEqual({ kind: "instant", epochMs: Date.UTC(2026, 0, 1, 10) });
    expect(end).toEqual({ kind: "instant", epochMs: Date.UTC(2026, 0, 1, 11) });
  });

  it("lists the excluded dates with and without the zero suffix, in order", () => {
    const listed = timesOf({
      name: "EXDATE",
      params: [],
      value: "20260102T100000.000Z,20260103T100000Z",
    });
    expect(listed).toEqual([
      { kind: "instant", epochMs: Date.UTC(2026, 0, 2, 10) },
      { kind: "instant", epochMs: Date.UTC(2026, 0, 3, 10) },
    ]);
  });

  it("keeps minute precision without a zone floating with second zero", () => {
    expect(timeOf(prop("20260101T1000"))).toEqual({
      kind: "floating",
      wall: { year: 2026, month: 1, day: 1, hour: 10, minute: 0, second: 0 },
    });
  });
});
