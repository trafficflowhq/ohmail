/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  desktopInvitationReceipts as receipts,
  forgetInvitationReceipts,
} from "../src/invitation-receipts.js";

const SCOPE = "invite-retry-deadline";
const ID = "visit";
const HOUR_MS = 3_600_000;

beforeEach(() => {
  localStorage.clear();
  forgetInvitationReceipts(SCOPE, false);
});
afterEach(() => {
  localStorage.clear();
  forgetInvitationReceipts(SCOPE, false);
});

describe("desktop invitation retry after a clock correction", () => {
  it("re-arms a long retry wait when the clock jumps back an hour", () => {
    const at = Date.UTC(2026, 10, 16, 8);
    const earlier = at - HOUR_MS;
    receipts.handled(SCOPE, new Set(), at);
    expect(receipts.post(SCOPE, ID, at, null, () => false)).toBe(false);

    receipts.handled(SCOPE, new Set([ID]), earlier);
    expect(receipts.retryAt(SCOPE, ID)).toBe(earlier + 8_000);

    const accept = vi.fn(() => true);
    receipts.handled(SCOPE, new Set([ID]), earlier + 7_999);
    expect(receipts.post(SCOPE, ID, earlier + 7_999, null, accept)).toBe(false);
    expect(accept).not.toHaveBeenCalled();
  });

  it("posts once the shortened wait has passed and keeps the letter handled", () => {
    const at = Date.UTC(2026, 10, 16, 8);
    const earlier = at - HOUR_MS;
    receipts.handled(SCOPE, new Set(), at);
    expect(receipts.post(SCOPE, ID, at, null, () => false)).toBe(false);
    receipts.handled(SCOPE, new Set([ID]), earlier);

    const accept = vi.fn(() => true);
    receipts.handled(SCOPE, new Set([ID]), earlier + 8_000);
    expect(receipts.post(SCOPE, ID, earlier + 8_000, null, accept)).toBe(true);
    expect(accept).toHaveBeenCalledTimes(1);

    expect(receipts.handled(SCOPE, new Set([ID]), earlier + 8_000).has(ID)).toBe(true);
    expect(receipts.post(SCOPE, ID, earlier + 8_000, null, accept)).toBe(false);
    expect(accept).toHaveBeenCalledTimes(1);
  });
});