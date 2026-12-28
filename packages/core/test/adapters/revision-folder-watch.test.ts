import { describe, expect, it } from "vitest";
import { decodeMailboxName, sessionUsesUtf8Names } from "../../src/adapters/imap.js";

describe("a revision-two-only session's folder names", () => {
  it("keeps the ampersand name literal when only IMAP4rev2 is advertised", () => {
    const client = { enabled: new Set<string>(), capabilities: new Map([["IMAP4rev2", true]]) };
    expect(sessionUsesUtf8Names(client)).toBe(true);
    expect(decodeMailboxName("R&D-2026", sessionUsesUtf8Names(client))).toBe("R&D-2026");
  });

  it("still decodes modified UTF-7 while rev1 is advertised, and stops once rev2 is enabled", () => {
    const revOne = {
      enabled: new Set<string>(),
      capabilities: new Map([["IMAP4rev1", true], ["IMAP4rev2", true]]),
    };
    expect(sessionUsesUtf8Names(revOne)).toBe(false);
    expect(decodeMailboxName("R&-D", sessionUsesUtf8Names(revOne))).toBe("R&D");
    const enabled = {
      enabled: ["imap4rev2"],
      capabilities: new Map([["IMAP4rev1", true], ["IMAP4rev2", true]]),
    };
    expect(sessionUsesUtf8Names(enabled)).toBe(true);
    expect(decodeMailboxName("R&-D", sessionUsesUtf8Names(enabled))).toBe("R&-D");
  });
});