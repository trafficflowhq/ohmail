import { describe, expect, it } from "vitest";
import { mailDate } from "../src/mail-date.js";

const prefix = "12 Apr 2026 14:30:00 ";

describe("mail date with an offset split between its digits", () => {
  it("keeps the half hour when the minutes fold onto a new line", () => {
    expect(mailDate(`${prefix}+05\r\n 30`)?.toISOString()).toBe("2026-04-12T09:00:00.000Z");
  });

  it("keeps the half hour when a comment sits between the sign and the minutes", () => {
    expect(mailDate(`${prefix}-03 (zone) 30`)?.toISOString()).toBe("2026-04-12T18:00:00.000Z");
  });

  it("still reads the unsplit colon form", () => {
    expect(mailDate(`${prefix}+05:30`)?.toISOString()).toBe("2026-04-12T09:00:00.000Z");
  });
});