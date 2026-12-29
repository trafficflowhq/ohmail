/** @vitest-environment jsdom */
/** Letters arriving change the port's version and cancel the settings wait; a cancelled wait must not push the climb. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarPort, CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import { useCalendarSettings } from "../../src/calsettings/settings-read.js";

const SAID: CalendarSettingsWire = {
  enabledAt: "2026-11-01T08:00:00.000Z",
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: null,
  dayToMinute: null,
  newEventsCalendarId: "cal-1",
};

beforeEach(() => vi.useFakeTimers());
afterEach(cleanup);
afterEach(() => vi.useRealTimers());

/** A port whose version moves: each bump stands for letters arriving. */
function burstPort(settings: () => Promise<CalendarSettingsWire>) {
  let stamp = 0;
  let notify: (() => void) | undefined;
  const port: CalendarPort = {
    newId: () => "burst-id",
    press: async () => ({ key: "write-key" }),
    flush: async () => undefined,
    verdict: () => null,
    events: () => [],
    settings,
    held: () => ({ window: { daysBack: 0, daysAhead: 0, maxRows: 0 }, loaded: [] }),
    load: "none",
    settingsVersion: () => 0,
    version: () => stamp,
    subscribe: (listener) => {
      notify = listener;
      return () => undefined;
    },
  };
  const bump = () => {
    stamp += 1;
    notify?.();
  };
  return { port, bump };
}

describe("settings after a mail burst during the wait", () => {
  it("keeps the short wait when version changes cancel it", async () => {
    let calls = 0;
    const settings = vi.fn(async () => {
      calls += 1;
      if (calls > 5) return { ...SAID, weekNumbers: true };
      throw new TypeError("no network");
    });
    const { port, bump } = burstPort(settings);
    const { result } = renderHook(() => useCalendarSettings(port, "none"));
    await act(async () => undefined);
    expect(settings).toHaveBeenCalledTimes(1);
    for (let index = 0; index < 4; index++) await act(async () => bump());
    expect(settings).toHaveBeenCalledTimes(5);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_999);
    });
    expect(settings).toHaveBeenCalledTimes(5);
    expect(result.current.said).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(settings).toHaveBeenCalledTimes(6);
    expect(result.current.said?.weekNumbers).toBe(true);
  });

  it("still climbs the waits when no version change interrupts", async () => {
    let calls = 0;
    const settings = vi.fn(async () => {
      calls += 1;
      if (calls > 2) return { ...SAID, weekNumbers: true };
      throw new TypeError("no network");
    });
    const { port } = burstPort(settings);
    const { result } = renderHook(() => useCalendarSettings(port, "none"));
    await act(async () => undefined);
    expect(settings).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(settings).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_999);
    });
    expect(settings).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(settings).toHaveBeenCalledTimes(3);
    expect(result.current.said?.weekNumbers).toBe(true);
  });
});
