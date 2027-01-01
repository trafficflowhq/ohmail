/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnectionRecord } from "@ohmail/wire";

const captured = vi.hoisted(() => ({ notices: [] as { kind: string; title: string }[] }));

vi.mock("../../src/frame/commands.js", async (load) => {
  const { heardNow } = await import("../support/heard-now.js");
  return {
    useFrame: () => ({
      host: {
        ...heardNow(),
        session: { scope: null },
      },
      commands: {},
    }),
    useNotice: (notices: { kind: string; title: string }[]) => {
      captured.notices = notices;
    },
  };
});
vi.mock("../../src/calendar/patterns.js", () => ({ useMailPatterns: () => false }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("@ohmail/app-logic/storage/persisted-ui", () => ({
  calendarNoticesKey: (scope: unknown) => `calendar:${String(scope)}`,
  usePersistedIdSet: () => new Set<string>(),
}));

import { calendarCheckDeadline, useCalendarConnectionNotice } from "../../src/calendar/connection-notice.js";

const DAY = Date.UTC(2026, 11, 25);
const connection: CalendarConnectionRecord = {
  id: "a",
  provider: "google",
  label: "A",
  status: "active",
  errorCode: null,
  grantMailboxId: null,
  serverHost: null,
  consentedAt: null,
  lastSyncedAt: null,
  nextPollAt: new Date(DAY + 1000).toISOString(),
  createdAt: new Date(DAY - 1000).toISOString(),
  updatedAt: new Date(DAY - 1000).toISOString(),
};

describe("the overdue warning when the clock moves back before the check is due", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(DAY);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("still warns about the missed check after a timer that fired too early", () => {
    const sources = { connections: new Map([["a", connection]]) };
    renderHook(() => useCalendarConnectionNotice(sources, true));
    const delay = calendarCheckDeadline(connection) - Date.now();
    act(() => {
      vi.setSystemTime(Date.now() - 1000);
    });
    act(() => {
      vi.advanceTimersByTime(delay);
    });
    expect(captured.notices).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(captured.notices).toHaveLength(1);
    expect(captured.notices[0]).toMatchObject({
      kind: "calendarConnection",
      title: "accounts.noticeOverdue",
    });
  });
});
