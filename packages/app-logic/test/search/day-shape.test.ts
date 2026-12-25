import { describe, expect, it } from "vitest";
import { dayBounds } from "../../src/search/dates.js";

describe("dayBounds shape", () => {
  it("refuses a sign in the year", () => {
    expect(dayBounds("2026-+1-01")).toBeNull();
  });

  it("refuses a space in the month", () => {
    expect(dayBounds("2026- 2-01")).toBeNull();
  });

  it("refuses letters in the year", () => {
    expect(dayBounds("2e03-01-01")).toBeNull();
  });

  it("refuses a signed day", () => {
    expect(dayBounds("2026-01-+1")).toBeNull();
  });

  it("refuses the 29th of a non-leap February", () => {
    expect(dayBounds("2026-02-29")).toBeNull();
  });

  it("refuses the 30th of February", () => {
    expect(dayBounds("2026-02-30")).toBeNull();
  });

  it("accepts a leap day", () => {
    const bounds = dayBounds("2024-02-29");
    expect(bounds).not.toBeNull();
    expect(new Date(bounds!.first).getTime()).toBeLessThan(new Date(bounds!.last).getTime());
  });

  it("accepts an ordinary day", () => {
    const bounds = dayBounds("2026-01-01");
    expect(bounds).not.toBeNull();
    expect(new Date(bounds!.first).getTime()).toBeLessThan(new Date(bounds!.last).getTime());
  });
});
