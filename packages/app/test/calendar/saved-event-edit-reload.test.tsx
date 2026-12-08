/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import {
  calendarRecord,
  connectionRecord,
  mirror,
  mountFrame,
  NONE,
  UPDATED,
  ZURICH,
} from "../calsetup/world.js";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const route = "#/cal/week/2026-11-16/e/firing";
const original = "Panel installation";
const unfinished = "Panel installation  moved indoors ";
const at = (hour: number) =>
  new Date(Date.UTC(2026, 10, 16, hour)).toISOString().slice(0, 19).replace(/[-:]/g, "");
const fixture: CalendarEventRecord = {
  id: "firing",
  calendarId: "cal-1",
  uid: "firing",
  recurrenceId: "",
  thisAndFuture: false,
  sequence: 0,
  status: "confirmed",
  title: original,
  notes: null,
  place: null,
  callLink: null,
  start: { kind: "zoned", value: at(9), zone: ZURICH },
  end: { kind: "zoned", value: at(10), zone: ZURICH },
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

function open() {
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord());
  world.put("calendar", "cal-1", calendarRecord());
  world.put("calendar_event", fixture.id, fixture);
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  const frame = mountFrame(route, world, NONE);
  return { ...frame, press };
}

it("retains the unfinished changes to a saved event after reload", async () => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  const first = open();
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const editor = within(screen.getByRole("dialog", { name: "Edit event" }));
  const title = editor.getByRole<HTMLInputElement>("textbox", { name: "Event title" });
  expect(title.value).toBe(original);
  fireEvent.change(title, { target: { value: unfinished } });
  fireEvent.click(editor.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(
    (await screen.findByRole<HTMLInputElement>("textbox", { name: "Event title" })).value,
    "Undo in the original tab restores the text",
  ).toBe(unfinished);
  expect(first.press).not.toHaveBeenCalled();
  first.unmount();

  const second = open();
  expect(
    await screen.findByRole("dialog", { name: original }),
    "the previously saved event remains intact",
  ).toBeTruthy();
  expect(second.press).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  expect(
    (await screen.findByRole<HTMLInputElement>("textbox", { name: "Event title" })).value,
    "reloading threw away the unsaved title of an existing event",
  ).toBe(unfinished);
  const reopenedEditor = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.click(reopenedEditor.getByRole("button", { name: "Close" }));
  second.unmount();

  open();
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  expect((await screen.findByRole<HTMLInputElement>("textbox", { name: "Event title" })).value).toBe(
    original,
  );
});
