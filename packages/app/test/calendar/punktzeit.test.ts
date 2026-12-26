import { describe, expect, it } from "vitest";
import { cleanTimeQuery, parseTimeInput } from "../../src/calendar/time-picker-options.js";

describe("dotted clock input", () => {
  it("cleans a complete dotted clock to a colon clock", () => {
    expect(cleanTimeQuery("9.30")).toBe("9:30");
    expect(cleanTimeQuery("14.45")).toBe("14:45");
  });

  it("parses dotted clocks like the colon form", () => {
    expect(parseTimeInput("9.30")).toBe(570);
    expect(parseTimeInput("14.45")).toBe(885);
  });

  it("keeps parsing the colon form", () => {
    expect(parseTimeInput("9:30")).toBe(570);
  });
});
