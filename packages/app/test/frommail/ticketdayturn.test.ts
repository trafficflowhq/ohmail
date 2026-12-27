/** @vitest-environment jsdom */
/** The FROM MAIL count follows the day's turn: a ticket for a spent day leaves the count at midnight. */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import { useFound } from "../../src/frommail/use-found.js";

const fx = vi.hoisted(() => ({
  rowsFor: (args: { todayKey: string }) =>
    args.todayKey === "2026-12-27"
      ? [{ id: "row-one", day: "2026-12-27", occurrence: null, alreadyOn: null }]
      : [],
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: { store: { entries: () => [] } } } }),
  useReport: () => () => undefined,
}));
vi.mock("../../src/frame/room.js", () => ({ usePressWhereOn: () => undefined }));
vi.mock("../../src/host/index.js", () => ({ NONE: "none" }));
vi.mock("../../src/text/index.js", () => ({
  useTimeZone: () => "UTC",
  useText: () => (word: string) => word,
}));
vi.mock("../../src/calsettings/device.js", () => ({ useCalendarDevice: () => undefined }));
vi.mock("../../src/calsettings/settings-read.js", () => ({ useCalendarSettings: () => ({ said: null }) }));
vi.mock("../../src/calendar/where.js", () => ({
  useSources: () => ({ events: [], calendars: [], connections: [], tones: new Map() }),
}));
vi.mock("@ohmail/app-logic/calendar/found", () => ({
  foundOf: (args: { todayKey: string }) => fx.rowsFor(args),
  targetCalendarOf: () => null,
  foundCalendarsOf: () => [],
  addFound: vi.fn(),
}));

const port = {} as unknown as CalendarPort;

describe("the FROM MAIL count across the day turn", () => {
  it("the ticket of the spent day leaves the count when midnight passes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T23:59:59.900Z"));
    try {
      const { result, unmount } = renderHook(() => useFound(port));
      expect(result.current?.today).toBe("2026-12-27");
      expect(result.current?.pending).toBe(1);
      await act(async () => {
        vi.advanceTimersByTime(200);
      });
      expect(result.current?.today).toBe("2026-12-28");
      expect(result.current?.pending).toBe(0);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
