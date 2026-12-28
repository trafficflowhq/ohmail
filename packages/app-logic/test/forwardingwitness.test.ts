import { describe, it, expect } from "vitest";
import { showInboundQuiet } from "../src/mail-state/mail-state.js";

/**
 * The forwarding notice needs the ACCOUNT's own scan (`hostedLastSyncAt`) as its evidence,
 * not the mirror's pull (`lastSyncAt`): a pull an hour ago says nothing about whether the
 * provider checks the mailbox. A row that never carries the hosted field at all keeps
 * reading the pull, the way the sister's rows do.
 */

const NOW = Date.parse("2026-08-29T12:00:00Z");

const row = {
  status: "connected",
  lastSyncAt: "2026-08-29T11:00:00.000Z",
  syncBlockedSince: null as string | null,
  inboundQuietSince: "2026-08-08T00:00:00.000Z",
  inboundQuietDismissedAt: null as string | null,
};

describe("showInboundQuiet — the hosted mailbox is checked before a forwarding problem is suggested", () => {
  it("hides while the account's own check is unknown, however fresh the pull", () => {
    expect(showInboundQuiet({ ...row, hostedLastSyncAt: null }, NOW)).toBe(false);
  });

  it("hides when the account's own check is stale", () => {
    expect(showInboundQuiet({ ...row, hostedLastSyncAt: "2026-08-27T11:00:00Z" }, NOW)).toBe(false);
  });

  it("still shows on a row that never carries the hosted field", () => {
    expect(showInboundQuiet(row, NOW)).toBe(true);
  });
});
