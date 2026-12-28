import { describe, expect, it } from "vitest";
import { imapDateTime } from "../src/adapters/imap.js";

/**
 * Some servers space the zone away from the clock: two spaces before UTC, a tab and two spaces
 * before GMT, two spaces before a trailing Z, or an attached numeric offset. One padding rule must
 * cover every zone; each of these must keep its arrival time instead of returning null.
 */
describe("imapDateTime — unevenly spaced zones", () => {
  it("reads a stamp with two spaces before UTC", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09  UTC")?.toISOString()).toBe("2026-10-24T23:29:09.000Z");
  });

  it("reads a stamp with a tab and two spaces before GMT", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09\t  GMT")?.toISOString()).toBe("2026-10-24T23:29:09.000Z");
  });

  it("reads a stamp with two spaces before a trailing Z", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09  Z")?.toISOString()).toBe("2026-10-24T23:29:09.000Z");
  });

  it("reads a stamp with two spaces before an attached numeric offset", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09 +01:30")?.toISOString()).toBe("2026-10-24T21:59:09.000Z");
  });

  it("keeps the spaced-out numeric offset crossing to the next day", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09 -0330")?.toISOString()).toBe("2026-10-25T02:59:09.000Z");
  });

  it("reads no time from a zone no clock can have", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09+9900")).toBeNull();
  });
});
