/**
 * The second zone's hour labels must not borrow the wrong hour across a clock change: a skipped
 * reading reads as unavailable, a repeated reading keeps its first occurrence, and an instant at
 * epoch zero is still a reading (not mistaken for "no reading").
 */
import { describe, expect, it } from "vitest";
import { intlZones, plainDate } from "@ohmail/cal-core";
import { otherHourLabels } from "../../src/calendar/grid/words.js";

const zones = intlZones();

describe("the second zone's hour labels across clock changes", () => {
  it("reads the skipped hours of the spring Sunday as unavailable, not the next hour", () => {
    const labels = otherHourLabels(plainDate(2026, 3, 29), "Europe/Zurich", "UTC", zones);
    expect(labels).toHaveLength(25);
    expect(labels.slice(1, 4)).toEqual(["00:00", "", "01:00"]);
  });

  it("keeps the first occurrence of a repeated hour on the autumn Sunday", () => {
    const labels = otherHourLabels(plainDate(2026, 10, 25), "Europe/Zurich", "UTC", zones);
    expect(labels[2]).toBe("00:00");
    expect(labels[24]).toBe("23:00");
  });

  it("reads the epoch's own midnight as a reading, not as unavailable", () => {
    const labels = otherHourLabels(plainDate(1970, 1, 1), "UTC", "UTC", zones);
    expect(labels[0]).toBe("00:00");
  });
});
