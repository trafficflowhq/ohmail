/** A period or duration whose seconds carry a tail of nothing but zeros reads the same as plain seconds. */
import { describe, expect, it } from "vitest";
import { parseDuration, parsePeriod } from "../src/ical/values.js";

describe("a zero-second tail", () => {
  it("reads a period whose duration ends in PT1800.000S as the half hour it is", () => {
    const period = parsePeriod("20261227T090000Z/PT1800.000S");
    expect(period).not.toBeNull();
    expect(period?.start.utc).toBe(true);
    expect(period?.end).toBeNull();
    expect(period?.duration?.seconds).toBe(1800);
  });

  it("reads a negative duration ending in PT900.0S as its minutes", () => {
    const duration = parseDuration("-PT900.0S");
    expect(duration).not.toBeNull();
    expect(duration?.negative).toBe(true);
    expect(duration?.seconds).toBe(900);
  });

  it("keeps plain seconds and refuses a nonzero fraction", () => {
    expect(parseDuration("PT1800S")?.seconds).toBe(1800);
    expect(parseDuration("PT1800.5S")).toBeNull();
  });
});
