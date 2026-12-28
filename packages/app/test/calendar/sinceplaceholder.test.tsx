/** @vitest-environment jsdom */
/**
 * The drawn Since word says what stands where no day is set: the empty word when there is none, the chosen day
 * after the name once a day is set.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DayField } from "../../src/calendar/DayField.js";
import { CALENDAR_DEVICE_START, CalendarDeviceContext } from "../../src/calsettings/device.js";
import { TextProvider } from "../../src/text/index.js";
import sharedEn from "../../messages/shared.en.json" with { type: "json" };

afterEach(cleanup);

/** Tuesday, and the day after it. */
const TODAY = "2026-08-04";
const NEXT = "2026-08-05";

function Room({ value, empty }: { value: string | null; empty?: string }) {
  return (
    <CalendarDeviceContext.Provider value={{ settings: CALENDAR_DEVICE_START, change: () => true }}>
      <TextProvider locale="en" messages={sharedEn} timeZone="Europe/Zurich">
        <DayField drawn label="Since" empty={empty} today={TODAY} value={value} onPick={vi.fn()} />
      </TextProvider>
    </CalendarDeviceContext.Provider>
  );
}

describe("the Since placeholder", () => {
  it("says Date while no day stands there", () => {
    render(<Room value={null} empty="Date" />);
    const button = screen.getByRole("button", { name: "Since" });
    expect(button.getAttribute("aria-description")).toBe("Date");
  });

  it("reads the chosen day after the name once a day is set", () => {
    const { rerender } = render(<Room value={null} empty="Date" />);
    rerender(<Room value={NEXT} empty="Date" />);
    const button = screen.getByRole("button", { name: "Since" });
    const word = button.textContent ?? "";
    expect(word).not.toBe("");
    expect(button.getAttribute("aria-description")).toBe(word);
  });

  it("stays silent when the empty word is the label itself", () => {
    const { rerender } = render(<Room value={NEXT} empty="Date" />);
    rerender(<Room value={null} />);
    const button = screen.getByRole("button", { name: "Since" });
    expect(button.getAttribute("aria-description")).toBeNull();
  });
});
