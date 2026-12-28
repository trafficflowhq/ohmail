/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { desktopInvitationReceipts as receipts, forgetInvitationReceipts } from "../src/invitation-receipts.js";

const SCOPE = "bellafter";
const ID = "past";
const HOUR_MS = 3_600_000;

beforeEach(() => {
  localStorage.clear();
  forgetInvitationReceipts(SCOPE, false);
});
afterEach(() => {
  localStorage.clear();
  forgetInvitationReceipts(SCOPE, false);
});

describe("desktop invitation after a sync gap", () => {
  it("keeps a finished meeting handled when the receipt is gone", () => {
    const end = Date.UTC(2026, 11, 26, 13);
    const now = end + 47 * HOUR_MS;
    const open = new Set([ID]);
    receipts.handled(SCOPE, new Set(), end - 7200000);
    expect(receipts.post(SCOPE, ID, end - 5400000, end, () => true)).toBe(true);
    receipts.handled(SCOPE, new Set(), now - 400);
    expect(receipts.handled(SCOPE, open, now, () => end).has(ID)).toBe(true);
    expect(receipts.handled(SCOPE, open, now + 1, () => now + HOUR_MS).has(ID)).toBe(false);
  });

  it("still announces a meeting whose end was read as UTC while the reader's day goes on", () => {
    const end = Date.UTC(2026, 11, 26, 16);
    receipts.handled(SCOPE, new Set(), end - HOUR_MS);
    expect(receipts.handled(SCOPE, new Set([ID]), end + HOUR_MS, () => end).has(ID)).toBe(false);
  });
});