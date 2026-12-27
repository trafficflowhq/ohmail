import { describe, expect, it } from "vitest";
import { cleanTimeQuery, parseTimeInput } from "../../src/calendar/time-picker-options.js";

describe("pasted German clock", () => {
  it("reads a pasted German clock with uhr", () => {
    expect(parseTimeInput("13 Uhr")).toBe(780);
    expect(cleanTimeQuery("9.30 Uhr")).toBe("9:30");
    expect(parseTimeInput("9.30 Uhr")).toBe(570);
  });

  it("keeps the meridian clock and refuses stacked suffixes", () => {
    expect(parseTimeInput("1.30 p.m.")).toBe(810);
    expect(parseTimeInput("9 pm Uhr")).toBeNull();
  });
});
