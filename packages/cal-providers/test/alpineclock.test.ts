/**
 * Google sometimes pads a zone name with spaces. A padded zone names the same zone: trim it before
 * looking it up, and let only-spaces fall back to the calendar's zone, so the local meeting stays.
 */
import { intlZones, wall, zoned } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { googleTimeOf } from "../src/google/convert.js";

const ZONES = intlZones();
const clock = { dateTime: "2026-12-27T09:30:00" };
const morning = zoned(wall(2026, 12, 27, 9, 30, 0), "Europe/Zurich");

describe("a padded zone keeps the local meeting", () => {
  it("takes a zone padded with spaces", () => {
    expect(googleTimeOf({ ...clock, timeZone: " Europe/Zurich " }, ZONES, "Europe/Zurich")).toEqual(morning);
  });

  it("takes the calendar's zone when the zone is only spaces", () => {
    expect(googleTimeOf({ ...clock, timeZone: "   " }, ZONES, "Europe/Zurich")).toEqual(morning);
  });

  it("keeps an explicit zone over the calendar's zone", () => {
    expect(googleTimeOf({ ...clock, timeZone: "Europe/Zurich" }, ZONES, "America/New_York")).toEqual(morning);
  });
});
