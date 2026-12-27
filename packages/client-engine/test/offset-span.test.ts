import { describe, expect, it, vi } from "vitest";
import { formattedFields, zonedFields } from "../src/zone.js";

/**
 * THE DAY SHORTCUT. A zone's offset is read once per UTC hour today; a steady day only needs that
 * once for the whole day, with the hour buckets answering a day whose ends disagree. On a quiet
 * day three instants across the day cost two probes; on a transition day each hour still reads
 * exactly as the platform reads it, on both sides of the switch.
 */

const ZONE = "Europe/Zurich";

describe("zonedFields' shared day-span offset", () => {
  it("reads three instants of a steady day with two probes", () => {
    const stamps = ["2026-06-10T00:10:00Z", "2026-06-10T11:20:00Z", "2026-06-10T23:50:00Z"];
    const wanted = stamps.map((s) => formattedFields(new Date(s), ZONE));
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    try {
      stamps.forEach((s, i) => {
        expect(zonedFields(new Date(s), ZONE), s).toEqual(wanted[i]);
      });
      expect(spy.mock.calls.length).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it("a transition day still reads each hour as formatToParts does", () => {
    // The spring switch falls at 01:00 UTC in Zurich, inside the day's first hour.
    const before = new Date("2026-03-29T00:55:00Z");
    const after = new Date("2026-03-29T01:05:00Z");
    expect(zonedFields(before, ZONE)).toEqual(formattedFields(before, ZONE));
    expect(zonedFields(after, ZONE)).toEqual(formattedFields(after, ZONE));
    expect(zonedFields(before, ZONE).hour).toBe(1);
    expect(zonedFields(after, ZONE).hour).toBe(3);
  });
});