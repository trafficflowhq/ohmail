/** @vitest-environment jsdom */
/**
 * THE STRIP'S WEEK NUMBER: pressing it opens the week at a day the strip shows, not at a hidden weekend day
 * that no date stands on.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import { CalendarMiniMonth } from "../../src/calendar/CalendarMiniMonth.js";
import { CalendarDeviceContext, CALENDAR_DEVICE_START } from "../../src/calsettings/device.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  const frame = () => ({
    host: { wires: { calendar: "none" } },
    route: { place: "week" },
    plan: { device: "phone" },
  });
  return { ...real, useFrame: frame as unknown as typeof real.useFrame };
});

vi.mock("../../src/calendar/where.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/where.js")>();
  return {
    ...real,
    useSources: (() => null) as unknown as typeof real.useSources,
    useFaces: (() => null) as unknown as typeof real.useFaces,
  };
});

const WORDS = calendarEn as unknown as Messages;
const ANCHOR = "2026-12-23";
const TODAY = "2026-12-25";

function stripTree(
  weekStart: number,
  weekends: boolean,
  onWeek: (day: string) => void,
  onPick: (day: string) => void,
) {
  return (
    <CalendarDeviceContext.Provider
      value={{ settings: { ...CALENDAR_DEVICE_START, weekends }, change: () => true }}
    >
      <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
        <CalendarMiniMonth
          anchor={ANCHOR}
          today={TODAY}
          weekStart={weekStart}
          weekNumbers
          mode="strip"
          onPick={onPick}
          onWeek={onWeek}
        />
      </TextProvider>
    </CalendarDeviceContext.Provider>
  );
}

afterEach(cleanup);

describe("the strip's week number", () => {
  it("on a Saturday-start week opens the first day the strip shows", () => {
    const onWeek = vi.fn();
    const onPick = vi.fn();
    render(stripTree(5, false, onWeek, onPick));
    expect(screen.getAllByRole("gridcell")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: /^Week [0-9]+$/ }));
    expect(onWeek).toHaveBeenCalledTimes(1);
    expect(onWeek).toHaveBeenCalledWith("2026-12-21");
    expect(onPick).not.toHaveBeenCalled();
  });

  it("on a Sunday-start week opens the first day the strip shows", () => {
    const onWeek = vi.fn();
    const onPick = vi.fn();
    render(stripTree(6, false, onWeek, onPick));
    expect(screen.getAllByRole("gridcell")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: /^Week [0-9]+$/ }));
    expect(onWeek).toHaveBeenCalledTimes(1);
    expect(onWeek).toHaveBeenCalledWith("2026-12-21");
    expect(onPick).not.toHaveBeenCalled();
  });

  it("with weekends on the strip keeps seven days and opens the week's own first", () => {
    const onWeek = vi.fn();
    const onPick = vi.fn();
    render(stripTree(6, true, onWeek, onPick));
    expect(screen.getAllByRole("gridcell")).toHaveLength(7);
    fireEvent.click(screen.getByRole("button", { name: /^Week [0-9]+$/ }));
    expect(onWeek).toHaveBeenCalledWith("2026-12-20");
    expect(onPick).not.toHaveBeenCalled();
  });
});
