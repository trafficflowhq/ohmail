import { describe, expect, it } from "vitest";
import { mailDate } from "../src/mail-date.js";

describe("mail date with a decimal comma in the fraction", () => {
  it("keeps the day of a comma-fraction clock with an offset", () => {
    expect(mailDate("Fri, 25 Dec 2026 12:34:56,789 +0230")?.toISOString()).toBe("2026-12-25T10:04:56.789Z");
  });

  it("keeps the day of a comma-fraction clock named CET", () => {
    expect(mailDate("Fri, 25 Dec 2026 12:34:56,789 CET")?.toISOString()).toBe("2026-12-25T11:34:56.789Z");
  });

  it("still reads the dot-fraction clock", () => {
    expect(mailDate("Fri, 25 Dec 2026 12:34:56.789 +0230")?.toISOString()).toBe("2026-12-25T10:04:56.789Z");
  });
});