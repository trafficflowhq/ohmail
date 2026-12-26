/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { KeyboardEvent } from "react";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import calmail from "../../messages/calmail.en.json" with { type: "json" };
import { timePickerHandlers } from "../../src/calendar/time-picker-handlers.js";
import type { EventDraft } from "../../src/calendar/event-draft.js";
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
it("holds the edit while the input method still builds a candidate", async () => {
  const { world } = open(meeting);
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const edit = within(screen.getByRole("dialog", { name: "Edit event" }));
  const title = edit.getByRole("textbox", { name: "Event title" });
  fireEvent.change(title, { target: { value: "Review" } });
  expect(edit.getByRole("button", { name: "Save" }).disabled).toBe(false);
  fireEvent.keyDown(title, { key: "Enter", isComposing: false, keyCode: 229 });
  expect(press).not.toHaveBeenCalled();
  fireEvent.keyDown(title, { key: "Enter", keyCode: 13 });
  expect(press).toHaveBeenCalledTimes(1);
  await act(async () => {});
});
it("leaves the clock end alone while a candidate is still building", () => {
  const draft: EventDraft = {
    title: "Review",
    day: "2026-12-25",
    endDay: null,
    from: "09:00",
    to: "10:00",
    allDay: false,
    busy: true,
    private: false,
    place: null,
    notes: null,
  };
  const change = vi.fn<(edit: Partial<EventDraft>) => void>();
  const setMenu = vi.fn();
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const event = {
    key: "ArrowDown",
    nativeEvent: { isComposing: false, keyCode: 229 },
    preventDefault,
    stopPropagation,
  } as unknown as KeyboardEvent<HTMLInputElement>;
  const anchor = { kind: "time", field: "to", anchor: {} as HTMLElement };
  timePickerHandlers(draft, "UTC", anchor, setMenu, change).timeKey("to", event);
  const spies = [change, setMenu, preventDefault, stopPropagation];
  expect(spies.map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0, 0]);
});
