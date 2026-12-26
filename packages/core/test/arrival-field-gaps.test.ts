import { describe, expect, it } from "vitest";
import { imapDateTime } from "../src/adapters/imap.js";

/**
 * Some servers pad the gaps around a date, the clock and the offset with tabs or repeats of a
 * space. The instant must be the same one as the compact form of the same offset.
 */
describe("imapDateTime — padding around date, clock and offset", () => {
  it("reads a doubled space before the offset as the server's instant", () => {
    expect(imapDateTime(" 7-Dec-2026  08:15:10 +0130")?.toISOString()).toBe("2026-12-07T06:45:10.000Z");
  });

  it("reads a tab before the offset as the server's instant", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09\t-03:30")?.toISOString()).toBe("2026-10-25T02:59:09.000Z");
  });

  it("keeps the compact offset form unchanged", () => {
    expect(imapDateTime("24-Oct-2026 23:29:09 -0330")?.toISOString()).toBe("2026-10-25T02:59:09.000Z");
  });
});