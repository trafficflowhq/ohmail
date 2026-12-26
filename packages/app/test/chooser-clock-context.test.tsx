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

it("gives two same-name meetings different clock descriptions and the later one carries the press", () => {
  const events = renderChooser([
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:morning@file",
    "SUMMARY:Review",
    "DTSTART:20261209T090000Z",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:afternoon@file",
    "SUMMARY:Review",
    "DTSTART:20261209T160000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
  const buttons = screen.getAllByRole("button", { name: "Review · 2026-12-09" });
  expect(buttons.map(descriptionOf)).toEqual(["09:00 UTC", "16:00 UTC"]);
  fireEvent.click(buttons[1]!);
  expect(choose).toHaveBeenCalledWith(events[1]);
});

it("leaves an all-day button without a clock description", () => {
  renderChooser([
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:holiday@file",
    "SUMMARY:Holiday",
    "DTSTART;VALUE=DATE:20261210",
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
  const button = screen.getByRole("button", { name: "Holiday · 2026-12-10" });
  expect(button.getAttribute("aria-describedby")).toBeNull();
});
