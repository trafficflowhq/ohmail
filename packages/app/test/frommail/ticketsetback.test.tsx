/** @vitest-environment jsdom */
/** A rejecting calendar press in Add must be said once as the unknown refusal, not left silent. */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import { useAdd } from "../../src/frommail/use-found.js";

const fx = vi.hoisted(() => ({ report: vi.fn() }));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: { store: { entries: () => [] } } } }),
  useReport: () => fx.report,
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

const rows = [
  { id: "row one", fields: { title: "row one" }, alreadyOn: null },
  { id: "row two", fields: { title: "row two" }, alreadyOn: null },
];

const reading = {
  rows,
  pending: 2,
  today: "2026-12-27",
  target: null,
  choices: [{ id: "c" }],
  toneOf: () => null,
  onCalendar: () => null,
} as unknown as Parameters<typeof useAdd>[1];

let ids = 0;
function portWith(press: ReturnType<typeof vi.fn>): CalendarPort {
  return {
    newId: () => `made-${(ids += 1)}`,
    press,
    flush: () => Promise.resolve(),
    verdict: () => ({ kind: "taken" }),
  } as unknown as CalendarPort;
}

function mount(port: CalendarPort) {
  return renderHook(() => useAdd(port, reading));
}

describe("Add against a rejecting calendar press", () => {
  beforeEach(() => fx.report.mockClear());

  it("the first press rejecting is said once as the unknown refusal and the batch stops", async () => {
    const press = vi
      .fn()
      .mockRejectedValueOnce(new Error("the calendar refused to be reached"))
      .mockResolvedValue({ key: "made" });
    const { result } = mount(portWith(press));
    await act(async () => {
      const settled = await result.current.add(reading.rows, "c");
      expect(settled).toBeUndefined();
    });
    expect(press).toHaveBeenCalledTimes(1);
    expect(fx.report.mock.calls).toEqual([["refusal.unknown"]]);
    expect(result.current.busy).toBe(false);
    await act(async () => {
      await result.current.add([reading.rows[0]], "c");
    });
    expect(press).toHaveBeenCalledTimes(2);
    expect(fx.report.mock.calls).toEqual([["refusal.unknown"], ["taken.create"]]);
    expect(result.current.busy).toBe(false);
  });

  it("a later press rejecting leaves no partial success and still says the refusal once", async () => {
    const press = vi
      .fn()
      .mockResolvedValueOnce({ key: "made" })
      .mockRejectedValue(new Error("the calendar went quiet"));
    const { result } = mount(portWith(press));
    await act(async () => {
      await result.current.add(reading.rows, "c");
    });
    expect(press).toHaveBeenCalledTimes(2);
    expect(fx.report.mock.calls).toEqual([["refusal.unknown"]]);
    expect(result.current.busy).toBe(false);
  });
});
