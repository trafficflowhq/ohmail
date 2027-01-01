/** @vitest-environment jsdom */
/**
 * THE SUMMARY WOKE WITH THE DEADLINE: with the mirror fixed and no rerender, the word turns to overdue at the
 * first millisecond past the deadline, and stays in step while the check is still inside its grace.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnectionRecord } from "@ohmail/app-logic/calendar";
import { useAccountsSummary } from "../../src/calsettings/accounts/summary.js";
import { connectionRecord } from "../calsetup/world.js";

const world = vi.hoisted(() => ({ connections: [] as unknown[] }));

vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  const { heardNow } = await import("../support/heard-now.js");
  return {
    ...real,
    useFrame: (() => ({
      host: heardNow(),
    })) as unknown as typeof real.useFrame,
  };
});
vi.mock("../../src/calsetup/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calsetup/index.js")>()),
  useCalendarMirror: () => ({ connections: world.connections, calendars: [] }),
}));
vi.mock("../../src/calsettings/settings-read.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calsettings/settings-read.js")>()),
  useSharedCalendarSettings: () => undefined,
}));
vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useText: () => (key: string) => key,
  useLocale: () => "en",
}));

afterEach(cleanup);

afterEach(() => {
  vi.useRealTimers();
});

const HOST = "calendar.example.test";

function record(over: Partial<CalendarConnectionRecord>): CalendarConnectionRecord {
  return connectionRecord({ id: "conn-1", serverHost: HOST, nextPollAt: null, ...over });
}

function showing(connections: CalendarConnectionRecord[]) {
  world.connections = connections;
  return renderHook(() => useAccountsSummary());
}

describe("The accounts summary wakes at the deadline", () => {
  it("turns overdue at the first millisecond past the deadline without a rerender", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-20T09:30:00.000Z"));
    // The check came due at 09:00, was last synced at 08:59, so the deadline is the first ms past 09:30.
    const { result } = showing([
      record({
        nextPollAt: "2026-11-20T09:00:00.000Z",
        lastSyncedAt: "2026-11-20T08:59:00.000Z",
        errorCode: null,
      }),
    ]);
    expect(result.current?.value).toBe("accounts.state.inStep");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current?.value).toBe("accounts.state.overdue");
  });

  it("stays in step while the check is inside its grace", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-20T09:00:00.000Z"));
    // Last synced exactly at the poll time: no overdue wake is due.
    const { result } = showing([
      record({ nextPollAt: "2026-11-20T09:00:00.000Z", lastSyncedAt: "2026-11-20T09:00:00.000Z" }),
    ]);
    expect(result.current?.value).toBe("accounts.state.inStep");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current?.value).toBe("accounts.state.inStep");
  });
});
