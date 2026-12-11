/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { parseIcsEvent } from "@ohmail/app-logic/calendar";
import { calendarFileSeed } from "../src/frame/calendar-file.js";
import { calendarRecord, connectionRecord, mirror, mountFrame, NONE } from "./calsetup/world.js";

afterEach(cleanup);

it("turns a handed calendar event into an editor seed without a write", () => {
  const event = parseIcsEvent(
    [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Planning",
      "DTSTART;TZID=Europe/Zurich:20261208T140000",
      "DTEND;TZID=Europe/Zurich:20261208T150000",
      "LOCATION:Room 2",
      "DESCRIPTION:Bring notes",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
  );
  expect(event).not.toBeNull();
  expect(calendarFileSeed(event!)).toMatchObject({
    title: "Planning",
    event: {
      day: "2026-12-08",
      from: "14:00",
      to: "15:00",
      zone: "Europe/Zurich",
      place: "Room 2",
      notes: "Bring notes",
    },
  });
});

it("hands the file to the unsaved editor and cancel makes no calendar write", async () => {
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord());
  world.put("calendar", "cal-1", calendarRecord());
  const press = vi.fn(async () => ({ key: "unused" }));
  world.port.press = press;
  mountFrame("#/cal/week/2026-12-08", world, NONE);
  window.dispatchEvent(
    new CustomEvent("ohmail:calendar-file", {
      detail: [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        "SUMMARY:Imported planning",
        "DTSTART;TZID=Europe/Zurich:20261208T140000",
        "DTEND;TZID=Europe/Zurich:20261208T150000",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    }),
  );
  await screen.findByRole("dialog", { name: "New event" });
  expect((screen.getByRole("textbox", { name: "New event" }) as HTMLInputElement).value).toBe(
    "Imported planning",
  );
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(press).not.toHaveBeenCalled();
});

it("closes the chooser for a calendar file with several events on Escape", async () => {
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord());
  world.put("calendar", "cal-1", calendarRecord());
  const press = vi.fn(async () => ({ key: "unused" }));
  world.port.press = press;
  mountFrame("#/cal/week/2026-12-08", world, NONE);
  const events = ["Planning", "Review"].flatMap((title) => [
    "BEGIN:VEVENT",
    `SUMMARY:${title}`,
    "DTSTART;VALUE=DATE:20261208",
    "DTEND;VALUE=DATE:20261209",
    "END:VEVENT",
  ]);
  window.dispatchEvent(
    new CustomEvent("ohmail:calendar-file", {
      detail: ["BEGIN:VCALENDAR", ...events, "END:VCALENDAR"].join("\r\n"),
    }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Choose an event" });
  expect(document.activeElement?.closest('[role="dialog"]')).toBe(dialog);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Choose an event" })).toBeNull();
  expect(press).not.toHaveBeenCalled();
});
