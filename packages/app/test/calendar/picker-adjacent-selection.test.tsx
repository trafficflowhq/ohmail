/** @vitest-environment jsdom */
/** The one month says picked only for days of the month it shows, not for a day outside it. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MonthPicker } from "../../src/calendar/MonthPicker.js";
import { CALENDAR_DEVICE_START, CalendarDeviceContext } from "../../src/calsettings/device.js";
import { TextProvider } from "../../src/text/index.js";
import sharedEn from "../../messages/shared.en.json" with { type: "json" };

afterEach(cleanup);

function Room({ children }: { children: ReactNode }) {
  return (
    <CalendarDeviceContext.Provider
      value={{ settings: { ...CALENDAR_DEVICE_START, weekStart: 0 }, change: () => true }}
    >
      <TextProvider locale="en" messages={sharedEn} timeZone="Europe/Zurich">
        {children}
      </TextProvider>
    </CalendarDeviceContext.Provider>
  );
}

describe("the month shown next to a picked day", () => {
  it("shows September with no cell selected", () => {
    const onPick = vi.fn();
    render(
      <Room>
        <MonthPicker today="2026-08-04" value="2026-08-31" onPick={onPick} takesKeys={false} />
      </Room>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(screen.getByRole("grid", { name: "September" })).toBeTruthy();
    expect(screen.queryAllByRole("gridcell", { selected: true })).toHaveLength(0);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("shows August again with its one picked day", () => {
    const onPick = vi.fn();
    render(
      <Room>
        <MonthPicker today="2026-08-04" value="2026-08-31" onPick={onPick} takesKeys={false} />
      </Room>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    const picked = screen.getAllByRole("gridcell", { selected: true });
    expect(picked).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Monday 31 August" }).closest("span[role=gridcell]")).toBe(
      picked[0],
    );
    expect(onPick).not.toHaveBeenCalled();
  });
});
