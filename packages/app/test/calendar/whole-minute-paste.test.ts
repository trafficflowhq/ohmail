import { describe, expect, it } from "vitest";
import { cleanTimeQuery, parseTimeInput } from "../../src/calendar/time-picker-options.js";

describe("whole-minute paste into the clock field", () => {
  it("cleans a whole-minute colon clock to a colon clock", () => {
    expect(cleanTimeQuery("09:30:00")).toBe("09:30");
    expect(cleanTimeQuery("1:30:00 p.m.")).toBe("1:30pm");
  });

  it("parses whole-minute pastes", () => {
    expect(parseTimeInput("09:30:00")).toBe(570);
    expect(parseTimeInput("1:30:00 p.m.")).toBe(810);
  });

  it("keeps seconds that are not zero unreadable", () => {
    expect(parseTimeInput("09:30:01")).toBe(null);
  });

  it("keeps the dotted german form", () => {
    expect(parseTimeInput("9.30 Uhr")).toBe(570);
  });
});
