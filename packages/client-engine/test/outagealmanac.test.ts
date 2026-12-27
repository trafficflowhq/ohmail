import { describe, expect, it } from "vitest";
import { lastCheckedAt } from "../src/ohbox-where.js";

/**
 * A mailbox unreachable since 09:00 UTC must not let the "Checked" line claim every mailbox was
 * checked at its older scan stamp. Measured red before: the connected outage row still yielded
 * the 08:00 stamp.
 */

const READ_MS = Date.parse("2026-12-26T09:05:00Z");
const STAMP = "2026-12-26T08:00:00Z";
const OUTAGE = "2026-12-26T09:00:00Z";

describe("the last-checked line during a server outage", () => {
  it("says nothing when a connected mailbox is unreachable", () => {
    const answer = lastCheckedAt(
      [{ status: "connected", lastSyncAt: STAMP, unreachableSince: OUTAGE }],
      READ_MS,
      READ_MS,
    );
    expect(answer).toBe(null);
  });

  it("keeps the stamp once the outage clears, and skips a disabled row that still carries it", () => {
    const answer = lastCheckedAt(
      [
        { status: "connected", lastSyncAt: STAMP, unreachableSince: null },
        { status: "disabled", lastSyncAt: STAMP, unreachableSince: OUTAGE },
      ],
      READ_MS,
      READ_MS,
    );
    expect(answer).toBe(STAMP);
  });
});