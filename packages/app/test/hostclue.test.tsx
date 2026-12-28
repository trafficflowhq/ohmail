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

it("tells two identical meetings apart by their organizer address", () => {
  const events = renderChooser([
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:a@file",
    "SUMMARY:Review",
    "DTSTART:20261209T090000Z",
    "ORGANIZER:mailto:a@example.test",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:b@file",
    "SUMMARY:Review",
    "DTSTART:20261209T090000Z",
    "ORGANIZER:mailto:b@example.test",
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
  const buttons = screen.getAllByRole("button", { name: "Review · 2026-12-09" });
  expect(buttons.map(descriptionOf)).toEqual(["09:00 UTC · a@example.test", "09:00 UTC · b@example.test"]);
  fireEvent.click(buttons[1]!);
  expect(choose).toHaveBeenCalledTimes(1);
  expect(choose).toHaveBeenCalledWith(events[1]);
});

it("keeps the room alone in the description when no organizer is given", () => {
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
