/**
 * COPYING A MEETING ACROSS THE AUTUMN CLOCK CHANGE: a two-hour meeting keeps its two hours.
 * Where the elapsed end would read back as another moment, the end is the instant itself; on an
 * ordinary day it stays a clock time in the same zone.
 */
import { instant, instantOf, intlZones, wall, zoned } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { implicitSeriesEnd } from "../src/series.js";

const ZONES = intlZones();

describe("a meeting copied across the autumn clock change", () => {
  it("keeps two hours on the day the clocks fall back", () => {
    const start = zoned(wall(2026, 10, 25, 1, 30), "Europe/Zurich");
    const end = implicitSeriesEnd(start, "PT2H", ZONES);
    // The wall reading 02:30 names the earlier moment (00:30 UTC); the elapsed end is the instant.
    expect(end).toEqual(instant(Date.UTC(2026, 9, 25, 1, 30)));
    const begin = instantOf(start, ZONES);
    const stop = end === null ? null : instantOf(end, ZONES);
    expect(begin?.epochMs).toBe(Date.UTC(2026, 9, 24, 23, 30));
    expect(stop?.epochMs).toBe(Date.UTC(2026, 9, 25, 1, 30));
    expect((stop?.epochMs ?? 0) - (begin?.epochMs ?? 0)).toBe(7200000);
  });

  it("keeps two hours as a clock time the day after the change", () => {
    const start = zoned(wall(2026, 10, 26, 1, 30), "Europe/Zurich");
    const end = implicitSeriesEnd(start, "PT2H", ZONES);
    expect(end).toEqual(zoned(wall(2026, 10, 26, 3, 30), "Europe/Zurich"));
  });
});
