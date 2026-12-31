/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import calmail from "../../messages/calmail.en.json" with { type: "json" };
import {
  NONE,
  UPDATED,
  ZURICH,
  calendarRecord,
  connectionRecord,
  mirror,
  mountFrame,
} from "../calsetup/world.js";

function afternoonMeeting(): CalendarEventRecord {
  return {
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
    start: { kind: "zoned", value: "20261116T140000", zone: ZURICH },
    end: { kind: "zoned", value: "20261116T143000", zone: ZURICH },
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
}

afterEach(cleanup);

it("shows the end moved along when the start is typed in the drawn form", async () => {
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord());
  world.put("calendar", "cal-1", calendarRecord());
  world.put("calendar_event", "firing", afternoonMeeting());
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: calmail });
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(await screen.findByRole("dialog", { name: "Edit event" }));
  fireEvent.change(form.getByLabelText("Start time"), { target: { value: "15:00" } });
  expect(form.getByLabelText("End time")).toHaveProperty("value", "15:30");
  expect(form.getByRole("button", { name: "End date" }).textContent).toBe(
    form.getByRole("button", { name: "Event date" }).textContent,
  );
});
