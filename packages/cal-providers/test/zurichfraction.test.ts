/**
 * Some providers write a local meeting time with comma milliseconds (09:30:00,000). The clock-only
 * reader must take it as the dot spelling reads it: a named zone's zoned clock, or a floating time
 * with no zone known.
 */
import { floating, intlZones, wall, zoned } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { googleTimeOf } from "../src/google/convert.js";

const ZONES = intlZones();

describe("clock time with comma milliseconds", () => {
  it("takes a comma fraction with a named zone as that zone's clock", () => {
    expect(googleTimeOf({ dateTime: "2026-12-29T09:30:00,000", timeZone: "Europe/Zurich" }, ZONES)).toEqual(
      zoned(wall(2026, 12, 29, 9, 30, 0), "Europe/Zurich"),
    );
  });

  it("takes a comma fraction with no zone as a floating clock", () => {
    expect(googleTimeOf({ dateTime: "2026-12-29T10:00:00,500" }, ZONES)).toEqual(
      floating(wall(2026, 12, 29, 10, 0, 0)),
    );
  });

  it("keeps the same answer for the dot spelling", () => {
    expect(googleTimeOf({ dateTime: "2026-12-29T10:00:00.500" }, ZONES)).toEqual(
      floating(wall(2026, 12, 29, 10, 0, 0)),
    );
  });
});
