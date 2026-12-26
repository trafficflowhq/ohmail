import { describe, expect, it, vi } from "vitest";
import { zonedMonth } from "../src/reader-clock.js";

/**
 * A long History fallback asks for the same calendar months again when the history reopens. Each
 * boundary midnight should be computed once per zone and month; a caller that keeps the returned
 * Date must not be able to change a later answer.
 */

describe("history boundary revisit", () => {
  it("draws Zurich months once and hands out fresh dates", () => {
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    try {
      const zone = "Europe/Zurich";
      const first = [zonedMonth(2026, 1, zone), zonedMonth(2026, 2, zone), zonedMonth(2026, 3, zone)];
      expect(first.map((w) => w.month)).toEqual(["2026-01", "2026-02", "2026-03"]);
      expect(
        first.map((w) => [w.start.toISOString(), w.end.toISOString()]),
      ).toEqual([
        ["2025-12-31T23:00:00.000Z", "2026-01-31T23:00:00.000Z"],
        ["2026-01-31T23:00:00.000Z", "2026-02-28T23:00:00.000Z"],
        ["2026-02-28T23:00:00.000Z", "2026-03-31T22:00:00.000Z"],
      ]);
      // Four distinct midnights, three formatter reads each.
      expect(spy).toHaveBeenCalledTimes(12);

      const before = first.map((w) => [w.month, w.start.toISOString(), w.end.toISOString()]);
      first[0]!.start.setTime(0);
      spy.mockClear();
      const again = [zonedMonth(2026, 1, zone), zonedMonth(2026, 2, zone), zonedMonth(2026, 3, zone)];
      expect(again.map((w) => [w.month, w.start.toISOString(), w.end.toISOString()])).toEqual(before);
      expect(spy).not.toHaveBeenCalled();

      const utc = zonedMonth(2026, 1, "UTC");
      expect(utc.start.toISOString()).toBe("2026-01-01T00:00:00.000Z");
      expect(utc.end.toISOString()).toBe("2026-02-01T00:00:00.000Z");
    } finally {
      spy.mockRestore();
    }
  });
});