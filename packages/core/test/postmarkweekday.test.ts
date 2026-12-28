import { describe, expect, it } from "vitest";
import { mailDate } from "../src/mail-date.js";

describe("mail date with a gap between the weekday and its comma", () => {
  it("reads the weekday time when a comment or a folded space separates it from the comma", () => {
    expect(mailDate("Mon (local), 28 Dec 2026 09:30 JST")?.toISOString()).toBe("2026-12-28T00:30:00.000Z");
    expect(mailDate("Mon\r\n\t, 28 Dec 2026 09:30 JST")?.toISOString()).toBe("2026-12-28T00:30:00.000Z");
  });

  it("keeps the plain weekday form on the same instant", () => {
    expect(mailDate("Mon, 28 Dec 2026 09:30 JST")?.toISOString()).toBe("2026-12-28T00:30:00.000Z");
  });
});