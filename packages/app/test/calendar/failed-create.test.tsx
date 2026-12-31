/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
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

afterEach(cleanup);

/** A new event this device holds alone: no uid, no writes, and no copy at our server. */
const held: CalendarEventRecord = {
  id: "kept-one",
  calendarId: "cal-1",
  uid: "",
  recurrenceId: "",
  thisAndFuture: false,
  sequence: 0,
  status: "confirmed",
  title: "Clay day",
  notes: null,
  place: "Studio 2",
  callLink: null,
  start: { kind: "zoned", value: "20261117T090000", zone: ZURICH },
  end: { kind: "zoned", value: "20261117T100000", zone: ZURICH },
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
  updatedAt: UPDATED,
};

it("says a new event our server refused is not saved, and lets the person reopen or discard it", async () => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  const w = mirror({
    enabledAt: UPDATED,
    secondZone: null,
    weekNumbers: false,
    dayFromMinute: null,
    dayToMinute: null,
    newEventsCalendarId: null,
  });
  w.put("calendar_connection", "conn-1", connectionRecord({ provider: "google" }));
  w.put("calendar", "cal-1", calendarRecord());
  w.put("calendar_event", held.id, held);
  const forget = vi.fn();
  w.port.events = () => [
    { record: held, waiting: null, refusal: "calendar_read_only", refusedWriteId: null, neverSent: true },
  ];
  w.port.forgetUnsentCreate = forget;
  mountFrame("#/cal/week/2026-11-16/e/kept-one", w, NONE);
  expect(await screen.findByText("You can only view this calendar.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Reopen draft" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
  expect(forget).toHaveBeenCalledWith("kept-one");
});
