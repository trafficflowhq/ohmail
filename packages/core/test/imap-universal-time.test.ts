import { describe, expect, it } from "vitest";
import { imapDateTime } from "../src/adapters/imap.js";

/**
 * Some servers write INTERNALDATE with a zone in words (UTC, GMT, or a trailing Z) instead of a
 * numeric offset. The fallback reader must keep that arrival time instead of losing it.
 */
describe("imapDateTime — zones written in words", () => {
  it("reads a stamp whose zone is UTC", () => {
    expect(imapDateTime("24-Oct-2026 06:29:09 UTC")?.toISOString()).toBe("2026-10-24T06:29:09.000Z");
  });

  it("reads a stamp whose zone is GMT", () => {
    expect(imapDateTime("24-Oct-2026 06:29:09 GMT")?.toISOString()).toBe("2026-10-24T06:29:09.000Z");
  });

  it("reads a stamp whose zone is a trailing Z", () => {
    expect(imapDateTime("24-Oct-2026 06:29:09Z")?.toISOString()).toBe("2026-10-24T06:29:09.000Z");
  });

  it("still reads a colon numeric offset with a fraction", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09.12 -03:30")?.toISOString()).toBe("2026-10-25T02:59:09.120Z");
  });
});