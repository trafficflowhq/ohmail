/** @vitest-environment jsdom */
/**
 * THE STRIP'S WEEK NUMBER, SPOKEN: two weeks that both read the same number must tell themselves
 * apart by the day the row opens on, and the press must still land where it landed before.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dayLong } from "@ohmail/app-logic/calendar";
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
const TODAY = "2026-12-25";
/** The description the button must carry: the day said long, as the app itself says it. */
const said = (day: string) => dayLong(day, "en", "2026");

function stripTree(
  anchor: string,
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
          anchor={anchor}
          today={TODAY}
          weekStart={6}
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

describe("the strip's week number, spoken", () => {
  it("two weeks of the same number are told apart by the day each opens on", () => {
    const onWeek = vi.fn();
    const onPick = vi.fn();
    render(stripTree("2027-01-06", false, onWeek, onPick));
    const first = screen.getByRole("button", { name: "Week 1" });
    expect(first.getAttribute("aria-description")).toBe(said("2027-01-04"));
    fireEvent.click(first);
    expect(onWeek).toHaveBeenCalledWith("2027-01-04");
    expect(onPick).not.toHaveBeenCalled();
    cleanup();

    const nextWeek = vi.fn();
    const nextPick = vi.fn();
    render(stripTree("2028-01-05", false, nextWeek, nextPick));
    const second = screen.getByRole("button", { name: "Week 1" });
    expect(second.getAttribute("aria-description")).toBe(said("2028-01-03"));
    fireEvent.click(second);
    expect(nextWeek).toHaveBeenCalledWith("2028-01-03");
    expect(nextPick).not.toHaveBeenCalled();
  });

  it("with weekends shown the same number describes and opens the row's own Sunday", () => {
    const onWeek = vi.fn();
    const onPick = vi.fn();
    render(stripTree("2027-01-06", true, onWeek, onPick));
    const button = screen.getByRole("button", { name: "Week 1" });
    expect(button.getAttribute("aria-description")).toBe(said("2027-01-03"));
    fireEvent.click(button);
    expect(onWeek).toHaveBeenCalledWith("2027-01-03");
    expect(onPick).not.toHaveBeenCalled();
  });
});
