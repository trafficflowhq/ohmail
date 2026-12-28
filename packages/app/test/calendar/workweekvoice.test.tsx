/** @vitest-environment jsdom */
/**
 * The strip's name says the first day the strip shows, the same day the week button opens.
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

function stripTree(weekStart: number, weekends: boolean, onWeek: (day: string) => void) {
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
          onPick={() => undefined}
          onWeek={onWeek}
        />
      </TextProvider>
    </CalendarDeviceContext.Provider>
  );
}

afterEach(cleanup);

describe("the strip's name and its week button", () => {
  it("with weekends hidden on a Saturday-start week both name the first shown day", () => {
    const onWeek = vi.fn();
    render(stripTree(5, false, onWeek));
    expect(screen.getByRole("grid", { name: "Week of Mon 21 Dec" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Week [0-9]+$/ }));
    expect(onWeek).toHaveBeenCalledWith("2026-12-21");
  });

  it("with weekends hidden on a Sunday-start week both name the first shown day", () => {
    const onWeek = vi.fn();
    render(stripTree(6, false, onWeek));
    expect(screen.getByRole("grid", { name: "Week of Mon 21 Dec" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Week [0-9]+$/ }));
    expect(onWeek).toHaveBeenCalledWith("2026-12-21");
  });

  it("with weekends shown both name the week's own first day", () => {
    const onWeek = vi.fn();
    render(stripTree(6, true, onWeek));
    expect(screen.getByRole("grid", { name: "Week of Sun 20 Dec" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Week [0-9]+$/ }));
    expect(onWeek).toHaveBeenCalledWith("2026-12-20");
  });
});
