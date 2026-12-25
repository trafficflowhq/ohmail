/** @vitest-environment jsdom */
/**
 * THE CALENDAR BUTTON AFTER ITS LAST CALENDAR LEAVES: it closes, not stays open — when the rows come back
 * the button waits for a new press.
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

const workRow = {
  id: "w",
  name: "Work",
  tone: "neutral" as const,
  shown: true,
  switchLabel: "Show Work",
  onToggle,
};

/** One account named Group, holding the given rows. */
function account(calendars: Rows[number]["calendars"]): Rows {
  return [{ id: "g", name: "Group", calendars }];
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

afterEach(cleanup);

describe("the calendars button after its last calendar leaves", () => {
  it("closes when every calendar is removed, and the button waits for a new press", () => {
    const view = render(tree(account([workRow])));
    fireEvent.click(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    view.rerender(tree(account([])));
    expect(screen.queryByRole("button", { name: "Calendars" })).toBeNull();
    view.rerender(tree(account([workRow])));
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("stays open while calendars are there, across a fresh press and new rows", () => {
    const view = render(tree(account([workRow])));
    fireEvent.click(trigger());
    view.rerender(tree(account([workRow])));
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("menu")).toBeTruthy();
  });
});
