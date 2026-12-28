import { describe, expect, it } from "vitest";
import { imapDateTime } from "../src/adapters/imap.js";

/**
 * Some runtimes leave the server's INTERNALDATE unpadded, with a one-digit day and hour. Each of
 * these must keep its arrival time instead of returning null; the padded control keeps its too.
 */
describe("imapDateTime — unpadded day and hour", () => {
  it("reads a stamp with a one-digit hour before a numeric offset", () => {
    expect(imapDateTime("24-Oct-2026 6:29:09 +0130")?.toISOString()).toBe("2026-10-24T04:59:09.000Z");
  });

  it("reads a stamp with a one-digit day, one-digit hour, fraction and coloned offset", () => {
    expect(imapDateTime(" 1-Jan-2026 0:15:00.7 +05:30")?.toISOString()).toBe("2025-12-31T18:45:00.700Z");
  });

  it("keeps the padded control stamp unchanged", () => {
    expect(imapDateTime("24-Oct-2026 06:29:09 +0130")?.toISOString()).toBe("2026-10-24T04:59:09.000Z");
  });
});