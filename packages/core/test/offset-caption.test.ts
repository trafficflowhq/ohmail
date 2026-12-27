import { describe, expect, it } from "vitest";
import { mailDate } from "../src/mail-date.js";

describe("mail date with a zone word after the numeric offset", () => {
  it("keeps the instant the signed digits give when a zone word trails the offset", () => {
    expect(mailDate("Fri, 25 Dec 2026 12:34 +0200 CEST")?.toISOString()).toBe("2026-12-25T10:34:00.000Z");
  });

  it("reads a zone word after an offset split from it by a line break", () => {
    expect(mailDate("25 Dec 2026 12:34 -0330\r\n nst")?.toISOString()).toBe("2026-12-25T16:04:00.000Z");
  });

  it("keeps the zone word before the offset reading the same", () => {
    expect(mailDate("Fri, 25 Dec 2026 12:34 CET +0200")?.toISOString()).toBe("2026-12-25T10:34:00.000Z");
  });
});