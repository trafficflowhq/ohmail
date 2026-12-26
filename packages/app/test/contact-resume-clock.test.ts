/** @vitest-environment jsdom */
/**
 * WHEN A PHONE RETURNS AFTER DAYS: a foreground wake refreshes Today's reading at once, so the day and the minute
 * are the clock's own after the jump; a push alone leaves the old reading standing; the minute interval keeps
 * ticking after the wake. The port is the stable empty one and the calendar functions are the real ones.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useOccurrencesAhead } from "../src/calmail/use-occurrences.js";

type WakeReason = "foreground" | "push";

const wakeCallbacks = new Set<(why: WakeReason) => void>();
const mockWake = {
  subscribe: (woke: (why: WakeReason) => void) => {
    wakeCallbacks.add(woke);
    return () => wakeCallbacks.delete(woke);
  },
};
const mockPort = {
  subscribe: () => () => undefined,
  version: () => 0,
  events: () => [] as readonly { id: number }[],
};
const mockEngine = { store: { entries: () => [] } };
const mockFrameValue = () => ({
  host: {
    wires: { calendar: mockPort },
    engine: mockEngine,
    signals: { wake: mockWake },
  },
});

vi.mock("../src/frame/commands.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/frame/commands.js")>();
  return { ...real, useFrame: () => mockFrameValue() };
});

vi.mock("../src/text/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/text/index.js")>();
  return { ...real, useTimeZone: () => "UTC" };
});

const wake = (): void => {
  act(() => {
    for (const woke of [...wakeCallbacks]) woke("foreground");
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-12-21T09:00:00.000Z"));
  wakeCallbacks.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  wakeCallbacks.clear();
});

it("reads the new day and minute at once when the phone returns to the foreground", () => {
  const { result } = renderHook(() => useOccurrencesAhead(0));
  expect(result.current?.now.day).toBe("2026-12-21");
  expect(result.current?.now.minute).toBe(540);
  vi.setSystemTime(Date.parse("2026-12-24T12:30:00.000Z"));
  /* Without the wake the old day and minute stand; this is the fault the fix answers. */
  expect(result.current?.now.day).toBe("2026-12-21");
  wake();
  expect(result.current?.now.day).toBe("2026-12-24");
  expect(result.current?.now.minute).toBe(750);
});

it("ignores a push, then the minute keeps ticking on from the woken reading, and unmount empties the wake set", () => {
  const { result, unmount } = renderHook(() => useOccurrencesAhead(0));
  vi.setSystemTime(Date.parse("2026-12-24T12:30:00.000Z"));
  act(() => {
    for (const woke of [...wakeCallbacks]) woke("push");
  });
  expect(result.current?.now.minute).toBe(540);
  wake();
  expect(result.current?.now.minute).toBe(750);
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(result.current?.now.minute).toBe(751);
  unmount();
  expect(wakeCallbacks.size).toBe(0);
});
