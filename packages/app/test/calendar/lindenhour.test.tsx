/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import calmail from "../../messages/calmail.en.json" with { type: "json" };
import {
  calendarRecord,
  connectionRecord,
  mirror,
  mountFrame,
  NONE,
  UPDATED,
  ZURICH,
} from "../calsetup/world.js";
const meeting: CalendarEventRecord = {
  id: "firing",
  calendarId: "cal-1",
  uid: "firing",
  recurrenceId: "",
  thisAndFuture: false,
  sequence: 0,
  status: "confirmed",
  title: "Kiln check",
  notes: null,
  place: "Workshop",
  callLink: null,
  start: { kind: "zoned", value: "20261116T090000", zone: ZURICH },
  end: { kind: "zoned", value: "20261116T100000", zone: ZURICH },
  duration: null,
  startsAt: UPDATED,
  endsAt: UPDATED,
  occurrenceAt: null,
  repeat: null,
  busy: true,
  private: false,
  organizer: null,
  myAnswer: null,
  heldBack: false,
  invitees: [],
  alarms: [],
  cut: false,
  writes: [],
  portableCopy: true,
  updatedAt: UPDATED,
};
function open(record: CalendarEventRecord) {
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord());
  world.put("calendar", "cal-1", calendarRecord());
  world.put("calendar_event", record.id, record);
  return { world, ...mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: calmail }) };
}
afterEach(cleanup);
it("holds the edit while a held Enter or Escape repeats after the time list closed", async () => {
  const { world } = open(meeting);
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const edit = within(screen.getByRole("dialog", { name: "Edit event" }));
  const title = edit.getByRole("textbox", { name: "Event title" });
  fireEvent.change(title, { target: { value: "Review" } });
  expect(edit.getByRole("button", { name: "Save" }).disabled).toBe(false);
  const start = edit.getByLabelText("Start time");
  fireEvent.change(start, { target: { value: "09:15" } });
  fireEvent.click(start);
  expect(start.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(start, { key: "Enter", keyCode: 13 });
  expect(start.getAttribute("aria-expanded")).toBe("false");
  fireEvent.keyDown(start, { key: "Enter", repeat: true, keyCode: 13 });
  expect(press).not.toHaveBeenCalled();
  expect(start.isConnected).toBe(true);
  fireEvent.click(start);
  expect(start.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(start, { key: "Escape", keyCode: 27 });
  expect(start.getAttribute("aria-expanded")).toBe("false");
  fireEvent.keyDown(start, { key: "Escape", repeat: true, keyCode: 27 });
  expect(screen.getByRole("dialog", { name: "Edit event" })).toBeTruthy();
  expect((title as HTMLInputElement).value).toBe("Review");
  expect(edit.getByRole("button", { name: "Save" }).disabled).toBe(false);
  expect(press).not.toHaveBeenCalled();
});
it("takes one fresh Enter on the title once", async () => {
  const { world } = open(meeting);
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const edit = within(screen.getByRole("dialog", { name: "Edit event" }));
  const title = edit.getByRole("textbox", { name: "Event title" });
  fireEvent.change(title, { target: { value: "Review" } });
  expect(edit.getByRole("button", { name: "Save" }).disabled).toBe(false);
  fireEvent.keyDown(title, { key: "Enter", keyCode: 13 });
  expect(press).toHaveBeenCalledTimes(1);
  await act(async () => {});
});
