/**
 * A calendar year read in UTC: the same offset is asked at every hour of every day, under either
 * spelling of the zone's name, so one held answer serves all of them — one conversion in total.
 * And a time past the range a date can reach answers nothing at all, without a conversion.
 */
import { describe, expect, it, vi } from "vitest";
import { intlZones } from "../src/time/zones.js";

describe("opening a year in utc", () => {
  it("every utc-hour query answers from one held offset, and a time past the date range answers null", () => {
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    try {
      const zones = intlZones();
      const morning = Date.UTC(2026, 0, 5, 9);
      const midday = Date.UTC(2026, 6, 6, 11);
      const winter = Date.UTC(2026, 11, 1, 14);
      expect(zones.offsetAt("UTC", morning)).toBe(0);
      expect(zones.offsetAt("Etc/UTC", midday)).toBe(0);
      expect(zones.offsetAt("UTC", winter)).toBe(0);
      expect(spy.mock.calls.length).toBe(1);
      expect(zones.offsetAt("UTC", Number.MAX_VALUE)).toBeNull();
      expect(spy.mock.calls.length).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("a zone with a moving offset keeps its own answers on the same source", () => {
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    try {
      const zones = intlZones();
      const morning = Date.UTC(2026, 0, 5, 9);
      const midday = Date.UTC(2026, 6, 6, 11);
      expect(zones.offsetAt("Europe/London", morning)).toBe(0);
      expect(zones.offsetAt("Europe/London", midday)).toBe(3_600_000);
      expect(spy.mock.calls.length).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });
});
