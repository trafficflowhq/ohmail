/** @vitest-environment jsdom */
/**
 * The one month a day is chosen in, on its own and in the card at a control: which days stand and what is said of
 * them, the keys over a month's edge, and that a day picked is the day named, once.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DatePicker } from "../../src/calendar/DatePicker.js";
import { DayField } from "../../src/calendar/DayField.js";
import { MonthPicker, type MonthPickerProps } from "../../src/calendar/MonthPicker.js";
import { CALENDAR_DEVICE_START, CalendarDeviceContext } from "../../src/calsettings/device.js";
import { TextProvider, type Locale } from "../../src/text/index.js";
import sharedDe from "../../messages/shared.de.json" with { type: "json" };
import sharedEn from "../../messages/shared.en.json" with { type: "json" };

afterEach(cleanup);

/** Tuesday, and the first day that may be picked is the one after. */
const TODAY = "2026-08-04";
const TOMORROW = "2026-08-05";

function Room({
  children,
  locale = "en",
  weekStart = 0,
}: {
  children: ReactNode;
  locale?: Locale;
  weekStart?: 0 | 6;
}) {
  return (
    <CalendarDeviceContext.Provider
      value={{ settings: { ...CALENDAR_DEVICE_START, weekStart }, change: () => true }}
    >
      <TextProvider locale={locale} messages={locale === "de" ? sharedDe : sharedEn} timeZone="Europe/Zurich">
        {children}
      </TextProvider>
    </CalendarDeviceContext.Provider>
  );
}

function open(over: Partial<MonthPickerProps> = {}, room: { locale?: Locale; weekStart?: 0 | 6 } = {}) {
  const onPick = vi.fn();
  render(
    <Room {...room}>
      <MonthPicker today={TODAY} value={null} onPick={onPick} {...over} />
    </Room>,
  );
  return onPick;
}

const day = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const keys = () => document.activeElement?.getAttribute("aria-label");
const press = (...names: string[]) =>
  names.forEach((key) => fireEvent.keyDown(document.activeElement!, { key }));

describe("the days that stand", () => {
  it("names each day in full, says today and the day picked, and turns the days before the first one off", () => {
    const onPick = open({ min: TOMORROW, value: "2026-08-12" });
    expect(day("Tuesday 4 August").getAttribute("aria-current")).toBe("date");
    expect(day("Tuesday 4 August").disabled).toBe(true);
    fireEvent.click(day("Tuesday 4 August"));
    expect(onPick).not.toHaveBeenCalled();
    const picked = screen.getAllByRole("gridcell", { selected: true });
    expect(picked).toHaveLength(1);
    expect(within(picked[0]!).getByRole("button").getAttribute("aria-label")).toBe("Wednesday 12 August");
    fireEvent.click(day("Thursday 20 August"));
    expect(onPick.mock.calls).toEqual([["2026-08-20"]]);
  });

  it("says that today is picked where it is", () => {
    open({ value: TODAY });
    const picked = screen.getByRole("gridcell", { selected: true });
    expect(within(picked).getByRole("button").getAttribute("aria-current")).toBe("date");
  });

  it("says what a day would book after its name, for the days that can be picked only", () => {
    const note = vi.fn(() => "09:00");
    open({ min: TOMORROW, note });
    expect(day("Wednesday 5 August, 09:00")).toBeTruthy();
    expect(day("Tuesday 4 August")).toBeTruthy();
    expect(note).not.toHaveBeenCalledWith(TODAY);
  });

  it("goes to no month without a day that can be picked", () => {
    open({ min: TOMORROW, max: "2026-09-10" });
    expect(day("Previous month").disabled).toBe(true);
    fireEvent.click(day("Next month"));
    expect(day("Next month").disabled).toBe(true);
    expect(day("Friday 11 September").disabled).toBe(true);
    expect(day("Previous month").disabled).toBe(false);
  });

  it("starts its weeks on the person's day and speaks their language", () => {
    open({ value: "2026-08-12" }, { locale: "de", weekStart: 6 });
    press("Home");
    expect(keys()).toBe("Sonntag, 9. August");
    expect(day("Vorheriger Monat")).toBeTruthy();
    expect(screen.getByRole("grid", { name: "August" })).toBeTruthy();
  });
});

describe("the keys over a month's edge", () => {
  it("opens on the first day that can be picked and never rests on one before it", () => {
    const onPick = open({ min: TOMORROW });
    expect(keys()).toBe("Wednesday 5 August");
    press("ArrowLeft", "ArrowUp", "PageUp");
    expect(keys()).toBe("Wednesday 5 August");
    press("Enter");
    expect(onPick).toHaveBeenCalledWith(TOMORROW);
  });

  it("lands a page on the same date, the first day that stands, or the last of a shorter month", () => {
    open({ min: "2028-02-20", value: "2028-03-31" });
    press("PageUp");
    expect(keys()).toBe("Tuesday, 29 February 2028");
    press("PageDown");
    expect(keys()).toBe("Wednesday, 29 March 2028");
    press("ArrowUp", "ArrowUp", "ArrowUp", "ArrowUp", "ArrowLeft", "ArrowLeft");
    expect(keys()).toBe("Monday, 28 February 2028");
  });

  it("keeps the keys on a way on, which can be pressed again", () => {
    open();
    const next = day("Next month");
    next.focus();
    fireEvent.click(next);
    fireEvent.click(next);
    expect(document.activeElement).toBe(next);
    expect(screen.getByRole("grid", { name: "October" })).toBeTruthy();
  });
});

it("in a card at its control: a pick answers once and gives the keys back, and so does Escape", () => {
  const onPick = vi.fn();
  const onClose = vi.fn();
  const anchor = document.body.appendChild(document.createElement("button"));
  const card = (
    <Room>
      <DatePicker
        label="Event date"
        anchor={anchor}
        today={TODAY}
        value={TODAY}
        onPick={onPick}
        onClose={onClose}
      />
    </Room>
  );
  const { unmount } = render(card);
  const dialog = within(screen.getByRole("dialog", { name: "Event date" }));
  expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Tuesday 4 August" }));
  press("ArrowRight", "Enter");
  expect(onPick.mock.calls).toEqual([[TOMORROW]]);
  press("Escape");
  expect(onClose).toHaveBeenCalledTimes(1);
  unmount();
  expect(document.activeElement).toBe(anchor);
  anchor.remove();
});

it("under its word: the month opens in place, and a pick or Escape gives the keys back to the word", () => {
  const onPick = vi.fn();
  const clear = vi.fn();
  render(
    <Room>
      <DayField
        label="Since"
        today={TODAY}
        value={TOMORROW}
        onPick={onPick}
        clear={{ label: "Clear", onPress: clear }}
      />
    </Room>,
  );
  const word = day("Since");
  expect(word.textContent).toBe("Wed 5 Aug");
  expect(word.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(word);
  expect(word.getAttribute("aria-expanded")).toBe("true");
  expect(keys()).toBe("Wednesday 5 August");
  press("ArrowRight", "Enter");
  expect(onPick.mock.calls).toEqual([["2026-08-06"]]);
  expect(screen.queryByRole("grid")).toBeNull();
  expect(document.activeElement).toBe(word);
  fireEvent.click(day("Since: Clear"));
  expect(clear).toHaveBeenCalledTimes(1);
});
