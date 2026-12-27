import { describe, expect, it } from "vitest";
import { cleanTimeQuery, parseTimeInput } from "../../src/calendar/time-picker-options.js";

describe("meridian with the last period left off", () => {
  it("folds 1:30 p.m without its final period", () => {
    expect(cleanTimeQuery("1:30 p.m")).toBe("1:30pm");
    expect(parseTimeInput("1:30 p.m")).toBe(810);
  });

  it("folds 12 a.m without its final period", () => {
    expect(cleanTimeQuery("12 a.m")).toBe("12am");
    expect(parseTimeInput("12 a.m")).toBe(0);
  });

  it("keeps the full dotted meridian", () => {
    expect(parseTimeInput("1:30 p.m.")).toBe(810);
  });
});
