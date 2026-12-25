/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import { useSaveTimes } from "../../src/calendar/save-status.js";

const events = [
  { record: { id: "a" }, stage: { at: "server", key: "k", wait: "checking" } },
] as unknown as EventWithWrites[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("shows a slow save on time after the wall clock moves back", () => {
  vi.setSystemTime(100000);
  const { result } = renderHook(() => useSaveTimes(events, true));
  act(() => vi.advanceTimersByTime(1000));
  vi.setSystemTime(20000);
  act(() => vi.advanceTimersByTime(1000));
  expect(result.current("a")).toBe(true);
});

it("keeps the save hidden until the full wait has passed", () => {
  vi.setSystemTime(100000);
  const { result } = renderHook(() => useSaveTimes(events, true));
  act(() => vi.advanceTimersByTime(1000));
  vi.setSystemTime(20000);
  act(() => vi.advanceTimersByTime(999));
  expect(result.current("a")).toBe(false);
  act(() => vi.advanceTimersByTime(1));
  expect(result.current("a")).toBe(true);
});
