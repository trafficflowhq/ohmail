/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnectionRecord, CalendarPort } from "@ohmail/app-logic/calendar";
import { useKeepGoing } from "../../src/calsetup/AfterSteps.js";

const SYNCED = "2026-11-01T08:00:00.000Z";
const DONE = "2026-12-25T00:00:00Z";

const h = vi.hoisted(() => ({
  report: vi.fn(),
  go: vi.fn(),
  off: vi.fn(),
  out: vi.fn(),
  look: null as null | (() => void),
  record: null as null | CalendarConnectionRecord,
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: {
      engine: {
        store: {
          entries: (kind: string) =>
            kind === "calendar_connection" && h.record !== null ? [{ entity: h.record }] : [],
        },
      },
    },
    commands: { go: h.go },
  }),
  useReport: () => h.report,
}));

vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));

const port = {
  events: (): ReturnType<CalendarPort["events"]> => [],
  subscribe: (changed: () => void) => {
    h.look = changed;
    return h.off;
  },
} as CalendarPort;

const connection = (over: Partial<CalendarConnectionRecord>): CalendarConnectionRecord => ({
  id: "a",
  provider: "google",
  label: null,
  status: "active",
  errorCode: null,
  grantMailboxId: null,
  serverHost: null,
  consentedAt: SYNCED,
  lastSyncedAt: null,
  createdAt: SYNCED,
  updatedAt: SYNCED,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.look = null;
  h.record = null;
});

describe("Keep going with an account whose calendars may be none", () => {
  it("stays quiet while the connection's first listing has not ended", () => {
    h.record = connection({});
    const { result } = renderHook(() => useKeepGoing(port, "a", h.out));
    result.current();
    expect(h.out).toHaveBeenCalledTimes(1);
    expect(h.look).not.toBeNull();
    expect(h.report).not.toHaveBeenCalled();
    expect(h.off).not.toHaveBeenCalled();
  });

  it("says the account holds no calendars once the listing ends empty, then stops watching", () => {
    h.record = connection({});
    const { result } = renderHook(() => useKeepGoing(port, "a", h.out));
    result.current();
    const record = h.record;
    if (record === null) throw new Error("the connection was expected");
    record.lastSyncedAt = DONE;
    h.look?.();
    expect(h.off).toHaveBeenCalledTimes(1);
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.report).toHaveBeenCalledWith(
      "calendars.none",
      expect.objectContaining({ action: "calendars.readyShow" }),
    );
    record.errorCode = "timeout";
    h.look?.();
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.off).toHaveBeenCalledTimes(1);
  });
});
