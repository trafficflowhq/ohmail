/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { parseIcsEvents, type IcsEventPreview } from "@ohmail/app-logic/calendar";
import { CalendarFileChooser } from "../src/frame/calendar-file-open.js";
import { TextProvider, type Messages } from "../src/text/index.js";
import calendarEn from "../messages/calendar.en.json" with { type: "json" };

const choose = vi.fn();

afterEach(() => {
  cleanup();
  choose.mockClear();
});

function renderChooser(lines: string[]): readonly IcsEventPreview[] {
  const events = parseIcsEvents(lines.join("\r\n"));
  render(
    <TextProvider locale="en" messages={calendarEn as Messages} timeZone="UTC">
      <CalendarFileChooser events={events} choose={choose} cancel={vi.fn()} />
    </TextProvider>,
  );
  return events;
}

function descriptionOf(button: HTMLElement): string | null {
  const id = button.getAttribute("aria-describedby");
  return id === null ? null : (document.getElementById(id)?.textContent ?? null);
}

it("tells simultaneous same-name meetings apart by their rooms", () => {
  const events = renderChooser([
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:east@file",
    "SUMMARY:Review",
    "DTSTART:20261209T090000Z",
    "LOCATION:East",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:west@file",
    "SUMMARY:Review",
    "DTSTART:20261209T090000Z",
    "LOCATION:West",
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
  const buttons = screen.getAllByRole("button", { name: "Review · 2026-12-09" });
  expect(buttons.map(descriptionOf)).toEqual(["09:00 UTC · East", "09:00 UTC · West"]);
  fireEvent.click(buttons[1]!);
  expect(choose).toHaveBeenCalledWith(events[1]);
});

it("gives an all-day event with a room the room alone, and none without", () => {
  renderChooser([
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:hall@file",
    "SUMMARY:Fair",
    "DTSTART;VALUE=DATE:20261210",
    "LOCATION:Hall",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:holiday@file",
    "SUMMARY:Holiday",
    "DTSTART;VALUE=DATE:20261211",
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
  expect(descriptionOf(screen.getByRole("button", { name: "Fair · 2026-12-10" }))).toBe("Hall");
  const holiday = screen.getByRole("button", { name: "Holiday · 2026-12-11" });
  expect(holiday.getAttribute("aria-describedby")).toBeNull();
});
