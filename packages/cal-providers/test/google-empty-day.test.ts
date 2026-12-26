/**
 * Google sometimes writes an empty or blank `date` field beside a valid `dateTime`. That blank date
 * is not a day event, so it must not take the day path: the timed event stays a timed event.
 */
import { intlZones, plainDate } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { googleTimeOf } from "../src/google/convert.js";

const ZONES = intlZones();
const dateTime = "2026-12-26T10:00:00Z";

describe("timed event beside a blank date field", () => {
  it("takes the timed moment when the date field is empty", () => {
    expect(googleTimeOf({ date: "", dateTime }, ZONES)).toEqual({ kind: "instant", epochMs: 1798279200000 });
  });

  it("takes the timed moment when the date field holds only spaces", () => {
    expect(googleTimeOf({ date: "   ", dateTime }, ZONES)).toEqual({
      kind: "instant",
      epochMs: 1798279200000,
    });
  });

  it("still takes the day when the date field names a real day", () => {
    expect(googleTimeOf({ date: "2026-12-25", dateTime }, ZONES)).toEqual(plainDate(2026, 12, 25));
  });
});
