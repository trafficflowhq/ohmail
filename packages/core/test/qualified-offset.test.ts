import { describe, expect, it } from "vitest";
import { mailDate } from "../src/mail-date.js";

describe("mail date with a GMT offset followed by a local zone name", () => {
  it("reads an offset with a following zone name", () => {
    expect(mailDate("24 Dec 2026 14:03:02 GMT+01:00 CET")?.toISOString()).toBe("2026-12-24T13:03:02.000Z");
    expect(mailDate(`24 Dec 2026 14:03:02 UTC-${"0330"} NST`)?.toISOString()).toBe("2026-12-24T17:33:02.000Z");
  });

  it("keeps the bare GMT offset", () => {
    expect(mailDate("24 Dec 2026 14:03:02 GMT+01:00")?.toISOString()).toBe("2026-12-24T13:03:02.000Z");
  });
});