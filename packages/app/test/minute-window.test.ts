/** @vitest-environment jsdom */
/**
 * THE MINUTE MOVES, THE LIST STAYS: over one day the occurrences are worked out once, however many one-minute acts
 * pass, and worked out again only when the day, the zone, the span or the port's version changes. Every answer is
 * the clock's own reading; the work is counted on the function that expands, never by time.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addDays, dayOfIso, isoOfDay, nowIn, occurrencesIn, readerZones } from "@ohmail/app-logic/calendar";
import { useOccurrencesAhead } from "../src/calmail/use-occurrences.js";
import { NONE } from "../src/host/index.js";

vi.mock("@ohmail/app-logic/calendar", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/calendar")>();
  return {
    ...real,
    occurrencesIn: vi.fn((input: Parameters<typeof real.occurrencesIn>[0]) => ({
      shown: input.events,
      hiddenBusy: [],
      capped: false,
    })),
  };
});

/** Every time the hook works the span's occurrences out. */
const work = vi.mocked(occurrencesIn);

let mockVersion = 0;
let mockEvents: readonly { id: number }[] = [];
let mockZoneName = "UTC";
let mockHasCalendar = true;
const mockListeners = new Set<() => void>();

const mockPort = {
  subscribe: (onAnswer: () => void) => {
    mockListeners.add(onAnswer);
    return () => mockListeners.delete(onAnswer);
  },
  version: () => mockVersion,
  events: () => mockEvents,
};
const mockEngine = { store: { entries: () => [] } };
const mockFrameValue = () => ({
  host: {
    wires: { calendar: mockHasCalendar ? mockPort : NONE },
    engine: mockEngine,
  },
});

vi.mock("../src/frame/commands.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/frame/commands.js")>();
  return { ...real, useFrame: () => mockFrameValue() };
});

vi.mock("../src/text/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/text/index.js")>();
  return { ...real, useTimeZone: () => mockZoneName };
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-03-10T09:00:00.000Z"));
  work.mockClear();
  mockVersion = 0;
  mockEvents = [];
  mockZoneName = "UTC";
  mockHasCalendar = true;
  mockListeners.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("keeps the shown list while the minute changes, and works it out again once the day turns", () => {
  mockEvents = Array.from({ length: 5000 }, (_, i) => ({ id: i }));
  const { result } = renderHook(() => useOccurrencesAhead(1));
  expect(work).toHaveBeenCalledTimes(1);
  expect(result.current?.now.day).toBe("2026-03-10");
  expect(result.current?.now.minute).toBe(540);
  const first = result.current?.shown;
  expect(first).toEqual(mockEvents);
  for (let step = 0; step < 60; step += 1) {
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(work, `minute act ${step}`).toHaveBeenCalledTimes(1);
    expect(result.current?.shown, `the same list, minute act ${step}`).toBe(first);
  }
  expect(result.current?.now.minute).toBe(600);
  vi.setSystemTime(Date.parse("2026-03-10T23:59:00.000Z"));
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(work).toHaveBeenCalledTimes(2);
  expect(result.current?.now.day).toBe("2026-03-11");
  expect(result.current?.now.minute).toBe(0);
  const last = work.mock.calls[1]?.[0];
  expect(last?.query.from).toEqual(dayOfIso("2026-03-11"));
  expect(last?.query.to).toEqual(dayOfIso(addDays("2026-03-11", 1)));
});

it("answers every drawn change with the clock's own reading, works out only on a change that matters, and is null without a calendar", () => {
  const zones = readerZones();
  const zoneNames = ["UTC", "Europe/Zurich"];
  let seed = 127;
  const next = (bound: number): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 4294967296) * bound);
  };
  mockEvents = Array.from({ length: 40 }, (_, i) => ({ id: i }));
  let days = 1;
  let reruns = 0;
  let lastKey = "";
  let lastShown: unknown = null;
  const hook = renderHook(({ span }: { span: number }) => useOccurrencesAhead(span), {
    initialProps: { span: days },
  });
  const settled = (message: string): void => {
    const answer = hook.result.current;
    expect(answer, message).not.toBeNull();
    const at = nowIn(Date.now(), mockZoneName, zones);
    expect(at, message).not.toBeNull();
    if (answer === null || at === null) return;
    const day = isoOfDay(at.day);
    const { nowMs, ...clock } = answer.now;
    expect(clock, message).toEqual({ day, minute: at.minutes, zone: mockZoneName, zones });
    // The moment behind the clock: the same minute, which a repeated hour cannot tell by itself.
    expect(Math.floor(nowMs! / 60_000), message).toBe(Math.floor(Date.now() / 60_000));
    expect(answer.shown, message).toEqual(mockEvents);
    const key = `${day}|${mockZoneName}|${days}|${mockVersion}`;
    const done = work.mock.calls.length;
    if (key === lastKey) {
      expect(done, `${message} with nothing changed`).toBe(reruns);
      expect(answer.shown, `${message}: the same list`).toBe(lastShown);
    } else {
      expect(done, `${message} with a change`).toBe(reruns + 1);
      const query = work.mock.calls[done - 1]?.[0]?.query;
      expect(query?.from, message).toEqual(dayOfIso(day));
      expect(query?.to, message).toEqual(dayOfIso(addDays(day, days)));
    }
    reruns = done;
    lastKey = key;
    lastShown = answer.shown;
  };
  settled("the first reading");
  for (let draw = 1; draw <= 24; draw += 1) {
    for (let step = 0; step < 4; step += 1) {
      const what = next(4);
      const message = `seed 127, draw ${draw}, step ${step}, pick ${what}`;
      if (what === 0) {
        const minute = next(1440);
        vi.setSystemTime(Date.parse("2026-03-10T00:00:00.000Z") + minute * 60_000);
        act(() => {
          vi.advanceTimersByTime(60_000);
        });
      } else if (what === 1) {
        mockVersion += 1;
        mockEvents = Array.from({ length: 40 }, (_, i) => ({ id: i, stamp: mockVersion }));
        act(() => {
          for (const onAnswer of [...mockListeners]) onAnswer();
        });
      } else if (what === 2) {
        days = next(2) + 1;
        hook.rerender({ span: days });
      } else {
        mockZoneName = zoneNames[next(2)] ?? "UTC";
        hook.rerender({ span: days });
      }
      settled(message);
    }
  }
  act(() => {
    mockHasCalendar = false;
  });
  hook.rerender({ span: days });
  expect(hook.result.current).toBeNull();
});
