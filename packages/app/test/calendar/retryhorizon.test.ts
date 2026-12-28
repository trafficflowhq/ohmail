/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarStage, EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import { saveStatus, useSaveTimes } from "../../src/calendar/save-status.js";

const stage: CalendarStage = {
  at: "server",
  key: "k",
  wait: "retry",
  nextAt: "2026-12-28T10:00:00Z",
};
const events = [{ record: { id: "a" }, stage }] as unknown as EventWithWrites[];

const t = ((key: string, values?: { time?: string }) =>
  values?.time ? `${key} ${values.time}` : key) as unknown as Parameters<typeof saveStatus>[4];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderStatus() {
  return renderHook(() => saveStatus(stage, useSaveTimes(events, true)("a"), undefined, "Team", t, t, "UTC"));
}

it("drops the retry promise once the retry time has passed", () => {
  vi.setSystemTime(Date.parse("2026-12-28T09:59:55Z"));
  const { result } = renderStatus();
  act(() => vi.advanceTimersByTime(2000));
  expect(result.current?.text).toBe("serverRetry 10:00");
  act(() => vi.advanceTimersByTime(3000));
  expect(result.current?.text).toBe("serverWaiting");
  expect(result.current?.mark).toBe("server");
  expect(result.current?.failed).toBe(false);
});

it("promises a retry only while its time is still ahead", () => {
  vi.setSystemTime(Date.parse("2026-12-28T10:00:00Z"));
  const past = saveStatus({ ...stage, nextAt: "2026-12-28T09:59:00Z" }, true, undefined, "Team", t, t, "UTC");
  expect(past?.text).toBe("serverWaiting");
  const future = saveStatus(
    { ...stage, nextAt: "2026-12-28T10:05:00Z" },
    true,
    undefined,
    "Team",
    t,
    t,
    "UTC",
  );
  expect(future?.text).toBe("serverRetry 10:05");
});
