import { describe, expect, it } from "vitest";
import { cleanTimeQuery, parseTimeInput } from "../../src/calendar/time-picker-options.js";

describe("a time copied through the end of a sentence", () => {
  it("reads an English clock with a terminal period", () => {
    expect(cleanTimeQuery("9:30 PM.")).toBe("9:30pm");
    expect(parseTimeInput("9:30 PM.")).toBe(1290);
  });

  it("reads a German clock with a terminal period", () => {
    expect(cleanTimeQuery("9.30 Uhr.")).toBe("9:30");
    expect(parseTimeInput("9.30 Uhr.")).toBe(570);
  });

  it("still refuses stacked suffixes", () => {
    expect(parseTimeInput("9 pm Uhr.")).toBeNull();
  });
});
