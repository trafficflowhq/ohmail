/** @vitest-environment jsdom */
/**
 * A suspended summary receipt that finishes after a later day's accepted post must not rewind the
 * recorded summary day, or another caller rings for a day already done.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CALENDAR_NOTICES_KEY, postCalendarSummaryOnce } from "../../src/notices/browser-channels.js";

const SCOPE = "agenda-local";
const scopedKey = `${CALENDAR_NOTICES_KEY}.${SCOPE}`;

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.removeItem(scopedKey);
  vi.restoreAllMocks();
});

describe("a late calendar summary receipt", () => {
  it("keeps the newer day when a suspended older post finishes late", async () => {
    localStorage.setItem(scopedKey, JSON.stringify({ showTitles: false }));
    let release!: (accepted: boolean) => void;
    const suspended = new Promise<boolean>((done) => {
      release = done;
    });
    const late = postCalendarSummaryOnce(
      SCOPE,
      "2026-12-26",
      () => true,
      () => suspended,
    );
    const laterDay = vi.fn(async () => true);
    await postCalendarSummaryOnce(SCOPE, "2026-12-27", () => true, laterDay);
    release(true);
    await late;
    const stored = JSON.parse(localStorage.getItem(scopedKey) ?? "{}") as Record<string, unknown>;
    expect(stored.summaryDay).toBe("2026-12-27");
    expect(stored.showTitles).toBe(false);
    expect(laterDay).toHaveBeenCalledTimes(1);
    const again = vi.fn(async () => true);
    await postCalendarSummaryOnce(SCOPE, "2026-12-27", () => true, again);
    expect(again).not.toHaveBeenCalled();
  });

  it("still rings once for a later day and records it", async () => {
    localStorage.setItem(scopedKey, JSON.stringify({ showTitles: false }));
    const post = vi.fn(async () => true);
    await postCalendarSummaryOnce(SCOPE, "2026-12-28", () => true, post);
    expect(post).toHaveBeenCalledTimes(1);
    const stored = JSON.parse(localStorage.getItem(scopedKey) ?? "{}") as Record<string, unknown>;
    expect(stored.summaryDay).toBe("2026-12-28");
  });
});
