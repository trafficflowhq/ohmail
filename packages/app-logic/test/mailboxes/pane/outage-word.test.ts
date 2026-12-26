import { describe, expect, it } from "vitest";
import { statusKey } from "../../../src/mailboxes/pane/rows.js";

/**
 * A mailbox whose server went unreachable must not be called connected or connecting: the
 * outage stamp rides on the row at any age, whatever the check stamps say.
 */
const outage = "2026-12-26T09:00:00Z";
const checked = "2026-12-26T08:00:00Z";

describe("statusKey of an unreachable mailbox", () => {
  it("a checked mailbox unreachable since then is an error, not a connection", () => {
    const m = { status: "connected", lastSyncAt: checked, unreachableSince: outage };
    expect(statusKey(m)).toBe("status_error");
  });

  it("an unchecked mailbox unreachable from its start is an error, not connecting", () => {
    const m = { status: "connected", lastSyncAt: null, unreachableSince: outage };
    expect(statusKey(m)).toBe("status_error");
  });

  it("an outage stamp cleared leaves the checked mailbox connected", () => {
    const m = { status: "connected", lastSyncAt: checked, unreachableSince: null };
    expect(statusKey(m)).toBe("status_connected");
  });
});
