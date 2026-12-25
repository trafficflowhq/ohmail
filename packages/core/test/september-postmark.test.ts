import { describe, expect, it } from "vitest";
import { mailDate } from "../src/mail-date.js";

describe("mail dated with the spelled-out ninth month", () => {
  it("reads the fourth-quarter spelling as the ninth month", () => {
    expect(mailDate("25 Sept 2026 12:34 CEST")?.toISOString()).toBe("2026-09-25T10:34:00.000Z");
    expect(mailDate("25 SEPT. 2026 12:34 CEST")?.toISOString()).toBe("2026-09-25T10:34:00.000Z");
  });

  it("keeps the three-letter spelling at the same instant", () => {
    expect(mailDate("25 Sep 2026 12:34 CEST")?.toISOString()).toBe("2026-09-25T10:34:00.000Z");
  });
});