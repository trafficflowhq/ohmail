/**
 * WHAT THE TEST ASKS: when a scheduled sync has already advanced a connection before a refused Check now
 * lands, the old refusal says nothing about the newer state and stays quiet.
 */
/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CalendarCheckScope, useCalendarCheck } from "../../src/calendar/check.js";

const report = vi.hoisted(() => vi.fn());
const mock = vi.hoisted(() => ({
  connections: [] as { id: string; provider: string; status: string; lastSyncedAt: string }[],
  check: vi.fn(),
}));

vi.mock("../../src/frame/commands.js", () => ({ useReport: () => report }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/calsetup/index.js", () => ({
  useCalendarMirror: () => ({ connections: mock.connections }),
  useSetupPort: () => ({ check: (id: string) => mock.check(id) }),
}));

const conn = (lastSyncedAt: string) => ({
  id: "conn-first",
  provider: "google",
  status: "active",
  lastSyncedAt,
});

beforeEach(() => {
  mock.check.mockReset();
});

afterEach(() => {
  cleanup();
  report.mockClear();
  mock.connections = [];
});

it.each([
  { atPress: "2026-12-28T08:00:00Z", now: "2026-12-28T09:00:00Z", reports: 0 },
  { atPress: "2026-12-28T08:00:00Z", now: "2026-12-28T08:00:00Z", reports: 1 },
])("reports $reports times when the sync time lands at $now", async ({ atPress, now, reports }) => {
  let refuse!: (reason: unknown) => void;
  const waiting = new Promise<void>((_resolve, reject) => {
    refuse = reject;
  });
  mock.connections = [conn(atPress)];
  mock.check.mockReturnValue(waiting);
  const view = renderHook(() => useCalendarCheck(), { wrapper: CalendarCheckScope });
  act(() => view.result.current!.run());
  expect(mock.check).toHaveBeenCalledTimes(1);
  mock.connections = [conn(now)];
  view.rerender();
  await act(async () => {
    refuse({ retryable: false });
  });
  expect(report).toHaveBeenCalledTimes(reports);
  if (reports > 0) expect(report).toHaveBeenCalledWith("notChecked");
  expect(view.result.current!.busy).toBe(false);
});
