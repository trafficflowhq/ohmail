/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SlotMenu } from "../../src/calendar/event-menu-trigger.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };

const words = calendarEn as Messages;

function mount(kind: "date" | "time") {
  const opener = document.createElement("button");
  document.body.append(opener);
  const context =
    kind === "date"
      ? { kind: "date", day: "2026-12-01", at: opener, opener }
      : { kind: "time", day: "2026-12-01", from: 555, to: 615, at: opener, opener };
  const onDay = vi.fn();
  const close = vi.fn();
  render(
    <TextProvider locale="en" timeZone="UTC" messages={words}>
      <SlotMenu context={context} create={null} onDay={onDay} close={close} place="week" />
    </TextProvider>,
  );
  return { opener, onDay, close };
}

afterEach(() => {
  cleanup();
  for (const node of document.body.querySelectorAll("button")) node.remove();
});

it("hears the whole date in a date menu's name", () => {
  mount("date");
  expect(screen.getByRole("menu", { name: "Month · Tuesday, 1 December 2026" })).toBeDefined();
});

it("hears the dated time in a time menu's name", () => {
  mount("time");
  expect(screen.getByRole("menu", { name: "Week · Tuesday, 1 December 2026, 09:15" })).toBeDefined();
});

it("still walks to the day", () => {
  const { onDay } = mount("date");
  fireEvent.click(screen.getByRole("menuitem", { name: "Go to this day" }));
  expect(onDay).toHaveBeenCalledTimes(1);
  expect(onDay).toHaveBeenCalledWith("2026-12-01");
});
