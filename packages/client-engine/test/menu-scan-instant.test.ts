import { describe, expect, it } from "vitest";
import { lastCheckedAt } from "../src/ohbox-where.js";

/**
 * A server clock ahead of the device must not certify a check: `lastCheckedAt` reads a stamp in the
 * future as an impossible check — `null` — and never answers a stamp that has not happened yet.
 */

const NOW = Date.parse("2026-12-27T09:00:00.000Z");

const row = (o: Partial<{ status: string; lastSyncAt: string | null; hostedLastSyncAt: string | null }>) => ({
  status: "connected",
  syncBlockedSince: null,
  lastSyncAt: null,
  ...o,
});

describe("lastCheckedAt against a future server check", () => {
  it("answers null for a mailbox stamped an hour past now", () => {
    expect(lastCheckedAt([row({ lastSyncAt: "2026-12-27T10:00:00.000Z" })], NOW, NOW)).toBeNull();
  });

  it("answers null when another mailbox carries a scan dated tomorrow, though the local stamps are past", () => {
    const rows = [
      row({ lastSyncAt: "2026-12-27T08:00:00.000Z" }),
      row({ lastSyncAt: "2026-12-27T08:30:00.000Z", hostedLastSyncAt: "2026-12-28T10:00:00.000Z" }),
    ];
    expect(lastCheckedAt(rows, NOW, NOW)).toBeNull();
  });

  it("accepts a hosted scan exactly at now, even with a local scan at 10:00, and answers the stamp when alone", () => {
    const withLocalFuture = [row({ lastSyncAt: "2026-12-27T10:00:00.000Z", hostedLastSyncAt: "2026-12-27T09:00:00.000Z" })];
    expect(lastCheckedAt(withLocalFuture, NOW, NOW)).toBe("2026-12-27T09:00:00.000Z");
    const alone = [row({ lastSyncAt: "2026-12-27T08:59:00.000Z", hostedLastSyncAt: "2026-12-27T09:00:00.000Z" })];
    expect(lastCheckedAt(alone, NOW, NOW)).toBe("2026-12-27T09:00:00.000Z");
  });
});