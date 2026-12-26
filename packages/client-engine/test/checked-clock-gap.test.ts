import { describe, expect, it } from "vitest";
import { CHECKED_FACTS_MAX_AGE_MS, lastCheckedAt } from "../src/ohbox-where.js";

const nowMs = Date.parse("2026-12-26T10:00:00Z");
const scanStamp = "2026-12-26T09:55:00Z";
const row = { status: "connected", syncBlockedSince: null, lastSyncAt: scanStamp };

describe("lastCheckedAt with the device clock moved back", () => {
  it("answers null when the mailbox facts were read later than the present clock", () => {
    expect(lastCheckedAt([row], nowMs + 3600000, nowMs)).toBeNull();
  });

  it("still takes the facts exactly at the freshness bound", () => {
    expect(lastCheckedAt([row], nowMs - CHECKED_FACTS_MAX_AGE_MS, nowMs)).toBe(scanStamp);
  });
});