/** @vitest-environment jsdom */
/**
 * A failed first reading is asked again, and the waiting belongs to the port that failed: a port opened after another
 * one refused starts at the short first wait, not at whatever the earlier port had climbed to.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarPort, CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import { useCalendarSettings } from "../../src/calsettings/settings-read.js";

afterEach(cleanup);

const SAID: CalendarSettingsWire = {
  enabledAt: "2026-11-01T08:00:00.000Z",
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: null,
  dayToMinute: null,
  newEventsCalendarId: "cal-1",
};

/** A port with nothing but the settings read to offer. */
function stubPort(settings: () => Promise<CalendarSettingsWire>): CalendarPort {
  return {
    newId: () => "fresh-id",
    press: async () => ({ key: "write-key" }),
    flush: async () => undefined,
    verdict: () => null,
    events: () => [],
    settings,
    held: () => ({ window: { daysBack: 0, daysAhead: 0, maxRows: 0 }, loaded: [] }),
    load: "none",
    version: () => 0,
    subscribe: () => () => undefined,
  };
}

describe("a fresh port's settings retry", () => {
  it("waits the short first delay for a port opened after another refused", async () => {
    vi.useFakeTimers();
    try {
      const refused = vi.fn().mockRejectedValue(new TypeError("no network"));
      const answered = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("no network"))
        .mockResolvedValue({ ...SAID, weekNumbers: true });
      const { result, rerender } = renderHook((port: CalendarPort) => useCalendarSettings(port, "none"), {
        initialProps: stubPort(refused),
      });
      await act(async () => undefined);
      expect(refused).toHaveBeenCalledTimes(1);
      rerender(stubPort(answered));
      await act(async () => undefined);
      expect(answered).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_999);
      });
      expect(answered).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(answered).toHaveBeenCalledTimes(2);
      expect(result.current.said?.weekNumbers).toBe(true);
      expect(refused).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("climbs the waits on one port that keeps refusing", async () => {
    vi.useFakeTimers();
    try {
      const settings = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("no network"))
        .mockRejectedValueOnce(new TypeError("no network"))
        .mockResolvedValue({ ...SAID, weekNumbers: true });
      const { result } = renderHook((port: CalendarPort) => useCalendarSettings(port, "none"), {
        initialProps: stubPort(settings),
      });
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
    } finally {
      vi.useRealTimers();
    }
  });
});
