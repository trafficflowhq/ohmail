import { describe, expect, it } from "vitest";
import { mailDate } from "../src/mail-date.js";

describe("mail date with German month names", () => {
  it.each([
    ["Mär", "2026-03-12T08:15:00.000Z"],
    ["März", "2026-03-12T08:15:00.000Z"],
    ["Mai", "2026-05-12T08:15:00.000Z"],
    ["Okt", "2026-10-12T08:15:00.000Z"],
    ["Dez", "2026-12-12T08:15:00.000Z"],
  ])("reads 12 %s 2026 09:15 +0100 as an instant", (month, iso) => {
    expect(mailDate(`12 ${month} 2026 09:15 +0100`)?.toISOString()).toBe(iso);
  });

  it("keeps the English spelling on the same date", () => {
    expect(mailDate("12 Dec 2026 09:15 +0100")?.toISOString()).toBe("2026-12-12T08:15:00.000Z");
  });
});