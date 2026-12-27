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

it("describes an hour-long and a two-hour meeting by their clock ranges and carries the second press", () => {
  const events = renderChooser([
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:short-review@file",
    "SUMMARY:Review",
    "DTSTART:20261209T090000Z",
    "DTEND:20261209T100000Z",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:long-review@file",
    "SUMMARY:Review",
    "DTSTART:20261209T090000Z",
    "DTEND:20261209T110000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
  const buttons = screen.getAllByRole("button", { name: "Review · 2026-12-09" });
  expect(buttons.map(descriptionOf)).toEqual(["09:00 UTC – 10:00 UTC", "09:00 UTC – 11:00 UTC"]);
  fireEvent.click(buttons[1]!);
  expect(choose).toHaveBeenCalledWith(events[1]);
});

it("keeps the start clock alone when the event has no end and keeps the room", () => {
  renderChooser([
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:hall-review@file",
    "SUMMARY:Review",
    "DTSTART:20261209T090000Z",
    "LOCATION:Hall",
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
  const button = screen.getByRole("button", { name: "Review · 2026-12-09" });
  expect(descriptionOf(button)).toBe("09:00 UTC · Hall");
});
