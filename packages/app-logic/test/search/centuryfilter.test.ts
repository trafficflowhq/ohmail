import { describe, expect, it } from "vitest";
import { dayBounds } from "../../src/search/dates.js";

describe("dayBounds for early imported mail", () => {
  it("accepts the last day of a short year", () => {
    const bounds = dayBounds("0099-12-31");
    expect(bounds).not.toBeNull();
    expect(bounds!.first).toBe(new Date("0099-12-31T00:00:00").toISOString());
    expect(bounds!.last).toBe(new Date(new Date("0100-01-01T00:00:00").getTime() - 1).toISOString());
  });

  it("accepts a leap day in a short year", () => {
    const bounds = dayBounds("0004-02-29");
    expect(bounds).not.toBeNull();
    expect(bounds!.first).toBe(new Date("0004-02-29T00:00:00").toISOString());
    expect(bounds!.last).toBe(new Date(new Date("0004-03-01T00:00:00").getTime() - 1).toISOString());
  });

  it("refuses the 29th of a non-leap short February", () => {
    expect(dayBounds("0099-02-29")).toBeNull();
  });
});
