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

it("tells a one-day fair from a three-day one by the last day and carries the second press", () => {
  const events = renderChooser([
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:one-day@file",
    "SUMMARY:Fair",
    "LOCATION:Hall",
    "DTSTART;VALUE=DATE:20261228",
    "DTEND;VALUE=DATE:20261229",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:three-days@file",
    "SUMMARY:Fair",
    "LOCATION:Hall",
    "DTSTART;VALUE=DATE:20261228",
    "DTEND;VALUE=DATE:20261231",
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
  const buttons = screen.getAllByRole("button", { name: "Fair · 2026-12-28" });
  expect(buttons.map(descriptionOf)).toEqual(["Hall", "2026-12-28 – 2026-12-30 · Hall"]);
  fireEvent.click(buttons[1]!);
  expect(choose).toHaveBeenCalledWith(events[1]);
});
