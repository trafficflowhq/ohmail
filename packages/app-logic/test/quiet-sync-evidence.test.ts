import { describe, it, expect } from "vitest";
import { showInboundQuiet } from "../src/mail-state/mail-state.js";

/**
 * A mailbox that reports an UNREADABLE date must not be claimed as evidence that
 * syncing works: `showInboundQuiet` reads `lastSyncAt` and `inboundQuietSince`
 * with `Date.parse`, which yields NaN for a truncated or bad stamp — and NaN
 * comparisons silently pass, so the notice could show over a row whose evidence
 * cannot be established. Unparseable stamps mean false.
 */

const NOW = Date.parse("2026-08-29T12:00:00Z");

const row = {
  status: "connected",
  lastSyncAt: "2026-08-29T11:00:00.000Z",
  syncBlockedSince: null as string | null,
  inboundQuietSince: "2026-08-08T00:00:00.000Z",
  inboundQuietDismissedAt: null as string | null,
};

describe("showInboundQuiet — an unreadable date is no evidence", () => {
  it("shows on the intact row at the same clock", () => {
    expect(showInboundQuiet(row, NOW)).toBe(true);
  });

  it("hides when lastSyncAt is truncated to a shape no clock can parse", () => {
    expect(showInboundQuiet({ ...row, lastSyncAt: "2026-08-29T11:" }, NOW)).toBe(false);
  });

  it("hides when inboundQuietSince is a bad stamp", () => {
    expect(showInboundQuiet({ ...row, inboundQuietSince: "bad" }, NOW)).toBe(false);
  });
});
