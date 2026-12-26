/** @vitest-environment jsdom */
/**
 * THE CALENDAR MENU SPEAKS THE VIEW-ONLY NOTE: the row name carries it, so a keyboard user hears which
 * calendars are view only; a row without the note keeps its plain name and still toggles.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarRailProps } from "@ohmail/ui/calendar";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import { CalendarSwatches } from "../../src/calendar/CalendarSwatches.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

type Rows = CalendarRailProps["calendars"]["accounts"];

const WORDS = calendarEn as unknown as Messages;
const onToggle = vi.fn();

/** One account named Team, holding the given rows. */
function account(calendars: Rows[number]["calendars"]): Rows {
  return [{ id: "t", name: "Team", calendars }];
}

function rowWith(switchLabel: string, viewOnlyLabel?: string) {
  const row = { id: "c", name: "Team", tone: "neutral" as const, shown: true, switchLabel, onToggle };
  return viewOnlyLabel === undefined ? row : { ...row, viewOnlyLabel };
}

function tree(rows: Rows) {
  return (
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <CalendarSwatches short={false} rows={rows} />
    </TextProvider>
  );
}

function trigger() {
  return screen.getByRole("button", { name: "Calendars" });
}

function open(rows: Rows) {
  render(tree(rows));
  fireEvent.click(trigger());
}

afterEach(() => {
  onToggle.mockClear();
  cleanup();
});

describe("the calendar menu names a view-only calendar", () => {
  it("spells the English pair into the row name, the note still shown once", () => {
    open(account([rowWith("Show Team", "View only")]));
    expect(screen.getByRole("menuitemcheckbox", { name: "Show Team, View only" })).toBeTruthy();
    expect(screen.getAllByText("View only")).toHaveLength(1);
  });

  it("spells the German pair into the row name", () => {
    open(account([rowWith("Team zeigen", "Nur ansehen")]));
    expect(screen.getByRole("menuitemcheckbox", { name: "Team zeigen, Nur ansehen" })).toBeTruthy();
    expect(screen.getAllByText("Nur ansehen")).toHaveLength(1);
  });

  it("keeps the plain name when no view-only note is there, and the press still toggles", () => {
    open(account([rowWith("Show Team")]));
    const item = screen.getByRole("menuitemcheckbox", { name: "Show Team" });
    expect(item).toBeTruthy();
    fireEvent.click(item);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith(false);
  });
});
