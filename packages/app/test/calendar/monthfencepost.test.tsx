/** @vitest-environment jsdom */
/**
 * A date picker left open when its range narrows: a month browsed to is kept only while it still holds a day that
 * can be picked; once it holds none, the picker returns to its own month instead of showing a month with no day.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { MonthPicker } from "../../src/calendar/MonthPicker.js";
import { CALENDAR_DEVICE_START, CalendarDeviceContext } from "../../src/calsettings/device.js";
import { TextProvider } from "../../src/text/index.js";
import sharedEn from "../../messages/shared.en.json" with { type: "json" };

afterEach(cleanup);

const TODAY = "2026-08-31";
const VALUE = "2026-10-10";

function Room({ children }: { children: ReactNode }) {
  return (
    <CalendarDeviceContext.Provider value={{ settings: CALENDAR_DEVICE_START, change: () => true }}>
      <TextProvider locale="en" messages={sharedEn} timeZone="Europe/Zurich">
        {children}
      </TextProvider>
    </CalendarDeviceContext.Provider>
  );
}

function pickable(over: { min?: string; max?: string }) {
  const onPick = vi.fn();
  const { rerender } = render(
    <Room>
      <MonthPicker today={TODAY} value={VALUE} takesKeys={false} onPick={onPick} {...over} />
    </Room>,
  );
  return {
    onPick,
    change: (next: { min?: string; max?: string }) =>
      rerender(
        <Room>
          <MonthPicker today={TODAY} value={VALUE} takesKeys={false} onPick={onPick} {...next} />
        </Room>,
      ),
  };
}

it("keeps a month browsed to while it still holds a pickable day, and steps home once the first day passes it", async () => {
  const { onPick, change } = pickable({ min: "2026-08-31" });
  fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
  fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
  expect(screen.getByRole("grid", { name: "August" })).toBeTruthy();
  change({ min: "2026-09-10" });
  await vi.waitFor(() => expect(screen.getByRole("grid", { name: "October" })).toBeTruthy());
  expect(screen.getByRole("button", { name: "Saturday 10 October" }).disabled).toBe(false);
  expect(onPick).not.toHaveBeenCalled();
});

it("keeps the month while the last day is still in it, and steps home once the last day leaves", async () => {
  const { onPick, change } = pickable({ max: "2026-12-20" });
  fireEvent.click(screen.getByRole("button", { name: "Next month" }));
  fireEvent.click(screen.getByRole("button", { name: "Next month" }));
  expect(screen.getByRole("grid", { name: "December" })).toBeTruthy();
  change({ max: "2026-12-15" });
  expect(screen.getByRole("grid", { name: "December" })).toBeTruthy();
  change({ max: "2026-11-15" });
  await vi.waitFor(() => expect(screen.getByRole("grid", { name: "October" })).toBeTruthy());
  expect(onPick).not.toHaveBeenCalled();
});
