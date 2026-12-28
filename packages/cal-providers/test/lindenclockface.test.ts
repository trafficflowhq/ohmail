/**
 * Google may write the space between date and clock time in a floating time as T, t or a single
 * space; all three read the same. The provider instant grammar already takes all three (see
 * json-answers' RFC3339); the clock-only grammar must not be narrower.
 */
import { floating, intlZones, wall } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { googleTimeOf } from "../src/google/convert.js";

const ZONES = intlZones();
/** Same reading for a space and for a letter: one local clock time, no zone, no offset. */
const floatingMorning = floating(wall(2026, 12, 26, 10, 15, 0));

describe("space between date and clock time in a floating appointment", () => {
  it("reads a single space between date and clock time", () => {
    expect(googleTimeOf({ dateTime: "2026-12-26 10:15:00" }, ZONES)).toEqual(floatingMorning);
  });

  it("reads a lowercase t between date and clock time", () => {
    expect(googleTimeOf({ dateTime: "2026-12-26t10:15:00" }, ZONES)).toEqual(floatingMorning);
  });

  it("still reads an uppercase T between date and clock time", () => {
    expect(googleTimeOf({ dateTime: "2026-12-26T10:15:00" }, ZONES)).toEqual(floatingMorning);
  });
});
