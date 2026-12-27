import { describe, expect, it } from "vitest";
import { imapDateTime } from "../src/adapters/imap.js";

/**
 * Some servers put fractional seconds in INTERNALDATE (`HH:MM:SS.fff`). The fallback reader
 * must keep that arrival time instead of refusing the stamp.
 */
describe("imapDateTime — fractional seconds", () => {
  it("keeps one decimal digit of seconds in a colon zone", () => {
    expect(imapDateTime(" 1-Jan-2026 00:15:00.7 +05:30")?.toISOString()).toBe("2025-12-31T18:45:00.700Z");
  });

  it("keeps six decimal digits in a compact zone, padded to milliseconds", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09.123456 -0330")?.toISOString()).toBe("2026-10-25T02:59:09.123Z");
  });

  it("still reads the same stamp without a fraction", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09 -0330")?.toISOString()).toBe("2026-10-25T02:59:09.000Z");
  });

  it("refuses a decimal point with no digits", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09. -0330")).toBeNull();
  });
});