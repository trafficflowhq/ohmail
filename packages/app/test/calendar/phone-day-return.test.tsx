/** @vitest-environment jsdom */
/**
 * A phone that slept days and wakes: with the timers asleep, the frame's wake signal refreshes the calendar
 * clock at once, while a push while away leaves it resting.
 */
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useNow } from "../../src/calendar/where.js";

let wakeCallbacks: Set<(why: "foreground" | "push") => void>;

const frame = {
  api: {
    host: {
      signals: {
        wake: {
          subscribe: (woke: (why: "foreground" | "push") => void) => {
            wakeCallbacks.add(woke);
            return () => wakeCallbacks.delete(woke);
          },
        },
      },
    },
  },
} as unknown as FrameInner;

const wrap = ({ children }: { children: ReactNode }) => (
  <FrameContext.Provider value={frame}>{children}</FrameContext.Provider>
);

const emit = (why: "foreground" | "push") => {
  act(() => {
    for (const woke of [...wakeCallbacks]) woke(why);
  });
};

beforeEach(() => {
  wakeCallbacks = new Set();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("jumps to the new day on a foreground wake after days away", () => {
  const stale = Date.parse("2026-12-26T23:59:55.000Z");
  vi.setSystemTime(stale);
  const { result, unmount } = renderHook(() => useNow(true), { wrapper: wrap });
  expect(result.current).toBe(stale);

  /* The phone slept days: the system clock jumped without the timers moving. */
  const fresh = Date.parse("2026-12-29T23:59:55.000Z");
  vi.setSystemTime(fresh);
  emit("foreground");
  expect(result.current).toBe(fresh);

  unmount();
  expect(wakeCallbacks.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("a push while away rests, and the inactive clock subscribes to nothing", () => {
  const stale = Date.parse("2026-12-26T23:59:55.000Z");
  vi.setSystemTime(stale);
  const { result, rerender, unmount } = renderHook(({ active }: { active: boolean }) => useNow(active), {
    wrapper: wrap,
    initialProps: { active: true },
  });
  expect(result.current).toBe(stale);

  emit("push");
  expect(result.current).toBe(stale);

  const fresh = Date.parse("2026-12-29T23:59:55.000Z");
  vi.setSystemTime(fresh);
  rerender({ active: false });
  expect(wakeCallbacks.size).toBe(0);

  emit("foreground");
  expect(result.current).toBe(stale);

  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
