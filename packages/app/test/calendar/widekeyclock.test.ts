import { describe, expect, it } from "vitest";
import { cleanTimeQuery, parseTimeInput } from "../../src/calendar/time-picker-options.js";

describe("full-width clock typing", () => {
  it("reads a full-width time with full-width colon and dot", () => {
    expect(cleanTimeQuery("９：３０")).toBe("9:30");
    expect(parseTimeInput("９：３０")).toBe(570);
    expect(parseTimeInput("０９３０")).toBe(570);
    expect(cleanTimeQuery("１３．１５ Uhr")).toBe("13:15");
    expect(parseTimeInput("１３．１５ Uhr")).toBe(795);
  });

  it("keeps the meridian clock and still refuses out-of-range and foreign digits", () => {
    expect(parseTimeInput("1:30 p.m.")).toBe(810);
    expect(parseTimeInput("２５：００")).toBeNull();
    expect(parseTimeInput("²:30")).toBeNull();
  });
});
