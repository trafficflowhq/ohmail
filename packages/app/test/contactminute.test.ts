/** @vitest-environment jsdom */
/**
 * Contact appointments refresh at midnight itself and when a frozen tab returns: the first tick of the clock
 * after 23:59:59 lands on the new day with minute 0, and a persisted pageshow at any frozen instant takes
 * the current reading without waiting for a minute boundary.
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

beforeEach(() => {
  vi.useFakeTimers();
  wakeCallbacks.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  wakeCallbacks.clear();
});

it("turns to the new day at midnight itself", () => {
  vi.setSystemTime(Date.parse("2026-12-26T23:59:59.000Z"));
  const { result } = renderHook(() => useOccurrencesAhead(0));

  act(() => {
    vi.advanceTimersByTime(1000);
  });

  expect(result.current?.now.day).toBe("2026-12-27");
  expect(result.current?.now.minute).toBe(0);
});

it("takes the current reading when a frozen tab returns", () => {
  vi.setSystemTime(Date.parse("2026-12-26T09:00:00.000Z"));
  const { result, unmount } = renderHook(() => useOccurrencesAhead(0));

  /* Simulate a frozen tab: clock jumps forward, then pageshow fires. */
  vi.setSystemTime(Date.parse("2026-12-29T08:05:00.000Z"));
  act(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });

  expect(result.current?.now.day).toBe("2026-12-29");
  expect(result.current?.now.minute).toBe(485);

  /* A push after another clock jump must leave that reading alone. */
  vi.setSystemTime(Date.parse("2026-12-30T12:30:00.000Z"));
  act(() => {
    for (const woke of [...wakeCallbacks]) woke("push");
  });

  expect(result.current?.now.day).toBe("2026-12-29");
  expect(result.current?.now.minute).toBe(485);

  unmount();
});
