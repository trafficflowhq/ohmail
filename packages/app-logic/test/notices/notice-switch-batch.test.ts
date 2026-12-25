/** @vitest-environment jsdom */
/**
 * Applying one set of calendar notice choices must land as ONE write of the scoped record, so a
 * subscriber never sees half the choices moved. Unrelated fields of the record keep their place,
 * and nothing changed means nothing written and no callback.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CALENDAR_NOTICES_KEY,
  adoptNoticeChoices,
  noticeChoicesVersion,
  storedCalendarChoices,
} from "../../src/notices/browser-channels.js";

const SCOPE = "agenda-local";
const scopedKey = `${CALENDAR_NOTICES_KEY}.${SCOPE}`;

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function calendarWrites(): string[] {
  const spy = vi.mocked(Storage.prototype.setItem);
  return spy.mock.calls
    .map((call) => call[0])
    .filter((key) => typeof key === "string" && key.startsWith(`${CALENDAR_NOTICES_KEY}.`));
}

describe("applying the calendar's notice choices", () => {
  it("lands three changes in one write and one callback that sees all of them", () => {
    const start = storedCalendarChoices(SCOPE);
    const spy = vi.spyOn(Storage.prototype, "setItem");
    const seen: ReturnType<typeof storedCalendarChoices>[] = [];
    const stop = noticeChoicesVersion.subscribe(() => seen.push(storedCalendarChoices(SCOPE)));
    try {
      adoptNoticeChoices(SCOPE, {
        cal_change: !start.cal_change,
        cal_found: !start.cal_found,
        summaryMinute: 500,
      });
    } finally {
      stop();
    }
    expect(calendarWrites()).toEqual([scopedKey]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.cal_change).toBe(!start.cal_change);
    expect(seen[0]?.cal_found).toBe(!start.cal_found);
    expect(seen[0]?.summaryAt).toBe(500);
    const stored = JSON.parse(localStorage.getItem(scopedKey) ?? "{}") as Record<string, unknown>;
    expect(stored.cal_change).toBe(!start.cal_change);
    expect(stored.cal_found).toBe(!start.cal_found);
    expect(stored.summaryAt).toBe(500);
  });

  it("keeps unrelated fields and stays silent when nothing changed", () => {
    localStorage.setItem(scopedKey, JSON.stringify({ summaryDay: "2026-12-24", showTitles: false }));
    const start = storedCalendarChoices(SCOPE);
    const same = {
      cal_alert: start.cal_alert,
      cal_invitation: start.cal_invitation,
      cal_change: start.cal_change,
      cal_answer: start.cal_answer,
      cal_found: start.cal_found,
      cal_summary: start.cal_summary,
    };
    const spy = vi.spyOn(Storage.prototype, "setItem");
    let callbacks = 0;
    const stop = noticeChoicesVersion.subscribe(() => {
      callbacks += 1;
    });
    try {
      // The very same choices: nothing moves.
      adoptNoticeChoices(SCOPE, same);
      // Mail only: the calendar's record is not touched at all.
      adoptNoticeChoices(SCOPE, same, false, true);
      // A scope this install may not write: no write, no callback, and "lost" stays the answer.
      adoptNoticeChoices(null, same);
    } finally {
      stop();
    }
    expect(spy).not.toHaveBeenCalled();
    expect(callbacks).toBe(0);
    const stored = JSON.parse(localStorage.getItem(scopedKey) ?? "{}") as Record<string, unknown>;
    expect(stored.summaryDay).toBe("2026-12-24");
    expect(stored.showTitles).toBe(false);
  });
});
