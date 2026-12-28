import { describe, expect, it } from "vitest";
import { mailDate } from "../src/mail-date.js";

describe("mail date with a folded offset before a zone name", () => {
  it("reads a split offset when a zone name trails after a line break", () => {
    expect(mailDate("12 Jun 2026 09:20:00 +02\r\n 00 CEST")?.toISOString()).toBe("2026-06-12T07:20:00.000Z");
  });

  it("reads a split offset across a comment when the zone name trails", () => {
    expect(mailDate("12 Jun 2026 09:20:00 -03 (zone) 30 NST")?.toISOString()).toBe("2026-06-12T12:50:00.000Z");
  });

  it("keeps the unsplit offset with a trailing zone name reading the same", () => {
    expect(mailDate("12 Jun 2026 09:20:00 +0200 CEST")?.toISOString()).toBe("2026-06-12T07:20:00.000Z");
  });
});