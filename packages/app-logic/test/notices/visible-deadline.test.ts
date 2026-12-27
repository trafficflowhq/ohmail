/**
 * A suspended tab: the wall clock passes the armed deadline without the timer running. A visible
 * visibilitychange must wake the due schedule at once; a hidden return stays silent, and stopping
 * the schedule silences a later visible return too.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { scheduleNoticeWake } from "../../src/notices/notice-delivery.js";

const inertReader = {} as EntityReader;
const SCOPE = "morning-page";

describe("scheduleNoticeWake on a visible return", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("a visible visibilitychange past the deadline wakes once at once", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    let seen: Array<[string, EntityReader]> = [];
    let firstDone = false;
    const stop = scheduleNoticeWake(
      {
        nextAtMs: () => (firstDone ? null : 60000),
        wake: (scope, reader) => {
          firstDone = true;
          seen = [...seen, [scope, reader]];
        },
      },
      SCOPE,
      inertReader,
    );
    try {
      vi.setSystemTime(65000);
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
      expect(seen).toEqual([[SCOPE, inertReader]]);
      window.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(60000);
      expect(seen).toEqual([[SCOPE, inertReader]]);
    } finally {
      stop();
    }
  });

  it("a hidden return at the overdue instant stays silent, and stop silences a later visible one", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const spy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    let wakes = 0;
    let firstDone = false;
    const stop = scheduleNoticeWake(
      {
        nextAtMs: () => (firstDone ? null : 60000),
        wake: () => {
          firstDone = true;
          wakes += 1;
        },
      },
      SCOPE,
      inertReader,
    );
    try {
      vi.setSystemTime(65000);
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
      expect(wakes).toBe(0);
      stop();
      spy.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
      expect(wakes).toBe(0);
    } finally {
      stop();
    }
  });
});
