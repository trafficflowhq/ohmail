import { describe, it, expect } from "vitest";
import { hasMailboxFailure, showInboundQuiet } from "../src/mail-state/mail-state.js";

/**
 * A mailbox whose server this install cannot reach is NOT evidence that syncing
 * works: while the outage stamp stands, the row must not claim "syncing works"
 * (which would send the person to look for forwarding rules on a server that
 * is not answering). The evidence dates, dismissal and freshness stay as they
 * are — only the health gate widens, by reusing the shared failure rule.
 */

const NOW = Date.parse("2026-08-29T12:00:00Z");

const row = {
  status: "connected",
  lastSyncAt: "2026-08-29T11:00:00.000Z",
  syncBlockedSince: null as string | null,
  inboundQuietSince: "2026-08-08T00:00:00.000Z",
  inboundQuietDismissedAt: null as string | null,
  unreachableSince: "2026-08-29T11:45:00Z" as string | null,
};

describe("showInboundQuiet — an unreachable mailbox is no evidence of healthy syncing", () => {
  it("stays hidden while the outage stamp stands", () => {
    expect(hasMailboxFailure(row)).toBe(true);
    expect(showInboundQuiet(row, NOW)).toBe(false);
  });

  it("shows again on the same row once the outage stamp is gone", () => {
    expect(showInboundQuiet({ ...row, unreachableSince: null }, NOW)).toBe(true);
  });
});
