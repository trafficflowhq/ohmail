/**
 * A Google clock time stops at the minute: "2026-12-27T10:30" is a minute-start, not a broken
 * second field. It must read as second zero of that wall, zoned or floating like any other.
 */
import { floating, intlZones, wall, zoned } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { googleTimeOf } from "../src/google/convert.js";

const ZONES = intlZones();

describe("minute-only clock time", () => {
  it("reads a Zurich minute start as second zero of the wall", () => {
    const got = googleTimeOf({ dateTime: "2026-12-27T10:30", timeZone: "Europe/Zurich" }, ZONES);
    expect(got).toEqual(zoned(wall(2026, 12, 27, 10, 30, 0), "Europe/Zurich"));
  });

  it("reads it floating without a zone", () => {
    const got = googleTimeOf({ dateTime: "2026-12-27T10:30" }, ZONES);
    expect(got).toEqual(floating(wall(2026, 12, 27, 10, 30, 0)));
  });

  it("keeps seconds and fraction as they are", () => {
    const got = googleTimeOf({ dateTime: "2026-12-27T10:30:42.5" }, ZONES);
    expect(got).toEqual(floating(wall(2026, 12, 27, 10, 30, 42)));
  });
});
