import { describe, expect, it } from "vitest";
import { mailDate } from "../src/mail-date.js";

describe("mail date when a zone offset folds before its colon", () => {
  it("reads a comment inside the offset and keeps its minutes", () => {
    expect(mailDate("12 Apr 2026 14:30:00 +05 (zone) : 30")?.toISOString()).toBe("2026-04-12T09:00:00.000Z");
    expect(mailDate("12 Apr 2026 14:30:00 -03\r\n :30")?.toISOString()).toBe("2026-04-12T18:00:00.000Z");
  });

  it("leaves a plain ISO string to the runtime, unchanged", () => {
    expect(mailDate("2026-04-12T14:30:00.000Z")?.toISOString()).toBe("2026-04-12T14:30:00.000Z");
  });
});