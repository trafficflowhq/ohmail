import { describe, it, expect } from "vitest";
import { showInboundQuiet } from "../src/mail-state/mail-state.js";

/**
 * While the server says fetching has fallen behind, the forwarding advice is
 * stale advice: the row's checks are not current, so the quiet notice is
 * withheld — the evidence, dismissal and everything beside it stay as they are.
 */

const NOW = Date.parse("2026-12-28T12:00:00Z");
const LAST_SYNC = "2026-12-28T10:00:00Z";

const row = {
  status: "connected",
  lastSyncAt: LAST_SYNC,
  syncBlockedSince: null as string | null,
  inboundQuietSince: "2026-12-01T10:00:00Z",
  inboundQuietDismissedAt: null as string | null,
};

describe("showInboundQuiet — no forwarding advice while mailbox checks are behind", () => {
  it("hides while the server says fetching is behind", () => {
    expect(showInboundQuiet({ ...row, fetching: { behind: true, since: LAST_SYNC } }, NOW)).toBe(false);
  });

  it("hides while behind even with no start time given", () => {
    expect(showInboundQuiet({ ...row, fetching: { behind: true, since: null } }, NOW)).toBe(false);
  });

  it("shows again once fetching has caught up", () => {
    expect(showInboundQuiet({ ...row, fetching: { behind: false, since: null } }, NOW)).toBe(true);
  });
});
