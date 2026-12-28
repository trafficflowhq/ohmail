import { describe, expect, it } from "vitest";
import { mailDate } from "../src/mail-date.js";

describe("mail date with a dotted German day", () => {
  it("reads Monday the seventh of December with a weekday abbreviation and dot", () => {
    expect(mailDate("Mo., 7. Dez. 2026 09:30 MEZ")?.toISOString()).toBe("2026-12-07T08:30:00.000Z");
  });

  it("reads the seventh of March with a dot on the day", () => {
    expect(mailDate("7. März 2026 10:00 +0100")?.toISOString()).toBe("2026-03-07T09:00:00.000Z");
  });

  it("keeps the plain spelling without the dot", () => {
    expect(mailDate("7 Dez 2026 09:30 MEZ")?.toISOString()).toBe("2026-12-07T08:30:00.000Z");
  });
});