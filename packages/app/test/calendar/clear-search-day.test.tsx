/** @vitest-environment jsdom */
/**
 * Pressing the Since day's clear button: once the button is gone the keys go back to the day's word, and a caller's
 * own focus move is kept.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ReactNode, type RefObject } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DayField } from "../../src/calendar/DayField.js";
import { CALENDAR_DEVICE_START, CalendarDeviceContext } from "../../src/calsettings/device.js";
import { TextProvider } from "../../src/text/index.js";
import sharedEn from "../../messages/shared.en.json" with { type: "json" };

afterEach(cleanup);

/** Tuesday, and the day the field carries is the one after. */
const TODAY = "2026-08-04";
const TOMORROW = "2026-08-05";

function Room({ children }: { children: ReactNode }) {
  return (
    <CalendarDeviceContext.Provider value={{ settings: CALENDAR_DEVICE_START, change: () => true }}>
      <TextProvider locale="en" messages={sharedEn} timeZone="Europe/Zurich">
        {children}
      </TextProvider>
    </CalendarDeviceContext.Provider>
  );
}

/** A drawn Since whose value the test takes off, with the slot ref and a neighbour beside it. */
function Hosted({
  slot,
  onPick,
  onClear,
  neighbour,
}: {
  slot: RefObject<HTMLButtonElement | null>;
  onPick: () => void;
  onClear: () => void;
  neighbour?: ReactNode;
}) {
  const [value, setValue] = useState<string | null>(TOMORROW);
  return (
    <Room>
      <DayField
        drawn
        label="Since"
        empty="Date"
        slot={slot}
        today={TODAY}
        value={value}
        onPick={onPick}
        clear={{
          label: "Clear",
          onPress: () => {
            onClear();
            setValue(null);
          },
        }}
        beside={neighbour}
      />
    </Room>
  );
}

describe("clearing the Since date", () => {
  it("brings the keys back to the day's word once the clear button is gone", () => {
    const onPick = vi.fn();
    const slot = { current: null as HTMLButtonElement | null };
    render(<Hosted slot={slot} onPick={onPick} onClear={vi.fn()} />);
    const clear = screen.getByRole<HTMLButtonElement>("button", { name: "Since: Clear" });
    clear.focus();
    fireEvent.click(clear);
    expect(screen.queryByRole("button", { name: "Since: Clear" })).toBeNull();
    expect(document.activeElement).toBe(slot.current);
    expect(slot.current?.getAttribute("aria-expanded")).toBe("false");
    expect(onPick).not.toHaveBeenCalled();
  });

  it("keeps the keys on the neighbour when the caller's callback has already moved them", () => {
    const onPick = vi.fn();
    const slot = { current: null as HTMLButtonElement | null };
    const neighbour = { current: null as HTMLInputElement | null };
    render(
      <Hosted
        slot={slot}
        onPick={onPick}
        onClear={() => neighbour.current?.focus()}
        neighbour={<input ref={neighbour} aria-label="Neighbour" />}
      />,
    );
    const clear = screen.getByRole<HTMLButtonElement>("button", { name: "Since: Clear" });
    clear.focus();
    fireEvent.click(clear);
    expect(document.activeElement).toBe(neighbour.current);
  });
});
