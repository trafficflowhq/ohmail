/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { parseIcsEvents, type IcsEventPreview } from "@ohmail/app-logic/calendar";
import { CalendarFileChooser } from "../src/frame/calendar-file-open.js";
import { TextProvider, type Messages } from "../src/text/index.js";
import calendarEn from "../messages/calendar.en.json" with { type: "json" };
import calendarDe from "../messages/calendar.de.json" with { type: "json" };

const choose = vi.fn();

afterEach(() => {
  cleanup();
  choose.mockClear();
});

function renderChooser(locale: "en" | "de"): readonly IcsEventPreview[] {
  const events = parseIcsEvents(
    [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:first@file",
      "SUMMARY:Review",
      "DTSTART:20261209T090000Z",
      "STATUS:CANCELLED",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:second@file",
      "SUMMARY:Review",
      "DTSTART:20261209T090000Z",
      "STATUS:CONFIRMED",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
  );
  render(
    <TextProvider
      locale={locale}
      messages={(locale === "en" ? calendarEn : calendarDe) as Messages}
      timeZone="UTC"
    >
      <CalendarFileChooser events={events} choose={choose} cancel={vi.fn()} />
    </TextProvider>,
  );
  return events;
}

function descriptionOf(button: HTMLElement): string | null {
  const id = button.getAttribute("aria-describedby");
  return id === null ? null : (document.getElementById(id)?.textContent ?? null);
}

it("tells a cancelled meeting from its replacement", () => {
  renderChooser("en");
  const buttons = screen.getAllByRole("button", { name: "Review · 2026-12-09" });
  expect(buttons.map(descriptionOf)).toEqual(["cancelled · 09:00 UTC", "09:00 UTC"]);
});

it("says the same in German and hands the first event on", () => {
  const events = renderChooser("de");
  const buttons = screen.getAllByRole("button", { name: "Review · 2026-12-09" });
  expect(buttons.map(descriptionOf)).toEqual(["abgesagt · 09:00 UTC", "09:00 UTC"]);
  fireEvent.click(buttons[0]!);
  expect(choose).toHaveBeenCalledWith(events[0]);
});
