import { describe, expect, it } from "vitest";
import { cleanTimeQuery, parseTimeInput } from "../../src/calendar/time-picker-options.js";

describe("dotted clock with meridian", () => {
  it("cleans a dotted clock with meridian to a colon clock", () => {
    expect(cleanTimeQuery("1.30 p.m.")).toBe("1:30pm");
    expect(cleanTimeQuery("12.15am")).toBe("12:15am");
  });

  it("parses a dotted clock with meridian", () => {
    expect(parseTimeInput("1.30 p.m.")).toBe(810);
    expect(parseTimeInput("12.15am")).toBe(15);
  });

  it("keeps parsing the colon clock with meridian", () => {
    expect(parseTimeInput("1:30 p.m.")).toBe(810);
  });
});
