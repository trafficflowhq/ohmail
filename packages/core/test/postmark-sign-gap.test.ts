import { describe, expect, it } from "vitest";
import { mailDate } from "../src/mail-date.js";

describe("mail date with the offset sign split from its time", () => {
  it("reads a positive offset split after its sign", () => {
    expect(mailDate("9 Sep 2026 10:15 +\r\n 0200")?.toISOString()).toBe("2026-09-09T08:15:00.000Z");
  });

  it("reads an offset split after its sign by a comment", () => {
    expect(mailDate("9 Sep 2026 10:15 - (west) 0330")?.toISOString()).toBe("2026-09-09T13:45:00.000Z");
  });

  it("keeps the plain negative offset on the same time", () => {
    expect(mailDate("9 Sep 2026 10:15 -0330")?.toISOString()).toBe("2026-09-09T13:45:00.000Z");
  });
});