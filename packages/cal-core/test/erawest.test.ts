import { describe, expect, it } from "vitest";
import { intlZones, wallIn } from "../src/index.js";

// A moment in astronomical year 1 reads as the year before on the far-western clocks.
describe("an imported midnight in a western zone", () => {
  const ms = Date.parse("0001-01-01T00:00:00Z");
  const zones = intlZones();

  it("holds the west-five offset at the first midnight", () => {
    expect(zones.offsetAt("Etc/GMT+5", ms)).toBe(-18000000);
  });

  it("shows the clock before midnight on the western side", () => {
    expect(wallIn(ms, "Etc/GMT+5", zones)).toEqual({
      year: 0,
      month: 12,
      day: 31,
      hour: 19,
      minute: 0,
      second: 0,
    });
  });

  it("holds the same offset five hours later", () => {
    expect(zones.offsetAt("Etc/GMT+5", ms + 5 * 60 * 60 * 1000)).toBe(-18000000);
  });

  it("shows the new year on the clock five hours in", () => {
    expect(wallIn(ms + 5 * 60 * 60 * 1000, "Etc/GMT+5", zones)).toEqual({
      year: 1,
      month: 1,
      day: 1,
      hour: 0,
      minute: 0,
      second: 0,
    });
  });
});
