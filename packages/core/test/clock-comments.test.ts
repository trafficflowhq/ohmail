import { describe, expect, it } from "vitest";
import { mailDate } from "../src/mail-date.js";

describe("mail date with comments beside the clock colon", () => {
  it("reads a time split by a comment before or across the colon", () => {
    expect(mailDate("Fri, 25 Dec 2026 12 (local): 34:00 CET")?.toISOString()).toBe("2026-12-25T11:34:00.000Z");
    expect(mailDate("Fri, 25 Dec 2026 12:34 (note):\r\n 00 CET")?.toISOString()).toBe("2026-12-25T11:34:00.000Z");
  });

  it("keeps the plain, offset and impossible forms on the same date", () => {
    expect(mailDate("Fri, 25 Dec 2026 12:34 CET")?.toISOString()).toBe("2026-12-25T11:34:00.000Z");
    expect(mailDate("Fri, 25 Dec 2026 12:34:56.789 +02:30")?.toISOString()).toBe("2026-12-25T10:04:56.789Z");
    expect(mailDate("31 Feb 2026 12:00 CET")).toBeNull();
  });
});