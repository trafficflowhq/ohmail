import { describe, expect, it } from "vitest";
import { imapDateTime } from "../src/adapters/imap.js";

/**
 * A zone offset may carry a colon (`+05:30`, `-03:30`) on some servers; the compact
 * RFC 3501 form (`+0530`) must keep working, and a half-written offset is no offset.
 */
describe("imapDateTime — a colon in the zone offset", () => {
  it("reads the colon form with a padded day as the server's instant", () => {
    expect(imapDateTime(" 1-Jan-2026 00:15:00 +05:30")?.toISOString()).toBe("2025-12-31T18:45:00.000Z");
  });

  it("reads the colon form with a negative offset as the server's instant", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09 -03:30")?.toISOString()).toBe("2026-10-25T02:59:09.000Z");
  });

  it("gives the same instant as the compact form of the same offset", () => {
    const colon = imapDateTime("24-Oct-2026 23:29:09 -03:30");
    const compact = imapDateTime("24-Oct-2026 23:29:09 -0330");
    expect(compact?.toISOString()).toBe("2026-10-25T02:59:09.000Z");
    expect(colon?.getTime()).toBe(compact?.getTime());
  });

  it("refuses a truncated offset", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09 -03:3")).toBeNull();
  });
});