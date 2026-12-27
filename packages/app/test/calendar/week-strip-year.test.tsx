/** @vitest-environment jsdom */
/**
 * THE STRIP'S NAME SAYS THE YEAR where the week is not in this year, so a screen reader tells
 * the first Monday of 2027 apart from the first Monday of 2038.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dayShort } from "@ohmail/app-logic/calendar";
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
const TODAY = "2026-12-26";

function stripTree(anchor: string) {
  return (
    <CalendarDeviceContext.Provider
      value={{ settings: { ...CALENDAR_DEVICE_START, weekends: true }, change: () => true }}
    >
      <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
        <CalendarMiniMonth
          anchor={anchor}
          today={TODAY}
          weekStart={0}
          weekNumbers
          mode="strip"
          onPick={() => {}}
          onWeek={() => {}}
        />
      </TextProvider>
    </CalendarDeviceContext.Provider>
  );
}

afterEach(cleanup);

describe("the strip names weeks of other years", () => {
  it("tells a week of another year apart by the year in its name", () => {
    const { rerender } = render(stripTree("2027-01-06"));
    expect(
      screen.getByRole("grid", { name: `Week of ${dayShort("2027-01-04", "en", TODAY.slice(0, 4))}` }),
    ).toBeDefined();
    rerender(stripTree("2038-01-06"));
    expect(
      screen.getByRole("grid", { name: `Week of ${dayShort("2038-01-04", "en", TODAY.slice(0, 4))}` }),
    ).toBeDefined();
  });

  it("keeps the plain name for a week in this year", () => {
    render(stripTree("2026-12-23"));
    expect(screen.getByRole("grid", { name: "Week of Mon 21 Dec" })).toBeDefined();
  });
});
