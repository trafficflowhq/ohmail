/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import { calendarRecord, connectionRecord, mirror, mountFrame, NONE, UPDATED } from "../calsetup/world.js";
import { letter } from "../reader/support/mail.js";

const prefs: CalendarSettingsWire = {
  enabledAt: UPDATED,
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: null,
  dayToMinute: null,
  newEventsCalendarId: "personal",
};

function world(autoSchedule: boolean) {
  const w = mirror(prefs);
  w.put("calendar_connection", "conn-1", connectionRecord());
  w.put("calendar", "personal", calendarRecord({ id: "personal", name: "Personal", autoSchedule }));
  Object.assign(w.engine.store, {
    get: (kind: string, id: string) =>
      w.engine.store.entries<{ id: string }>(kind).find(({ entity }) => entity.id === id)?.entity,
  });
  return w;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-16T08:00:00Z"));
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  window.localStorage.removeItem("ohmail.ui.calendar.newEventDraft.acct-1");
  vi.useRealTimers();
});

it("keeps the no-invitations warning through a manual hour and place", async () => {
  const w = world(false);
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  const refused = () => form.queryByText("This calendar does not support invitations.");
  expect(refused()).toBeNull();
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), {
    target: { value: "Planning with team" },
  });
  expect(refused()).toBeTruthy();
  fireEvent.change(form.getByLabelText("Start time"), { target: { value: "16:30" } });
  expect(form.getByLabelText("Start time")).toHaveProperty("value", "16:30");
  expect(refused()).toBeTruthy();
  fireEvent.click(form.getByRole("button", { name: "Place" }));
  const place = form.getByLabelText("Place");
  fireEvent.change(place, { target: { value: "The rooftop" } });
  fireEvent.keyDown(place, { key: "Enter" });
  expect(refused()).toBeTruthy();
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({ event: expect.objectContaining({ invitees: [] }) }),
  );
  await act(async () => {});
});

it("clears the warning when the named guest leaves the title", async () => {
  const w = world(false);
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  const line = form.getByRole("textbox", { name: "New event" });
  const refused = () => form.queryByText("This calendar does not support invitations.");
  expect(refused()).toBeNull();
  fireEvent.change(line, { target: { value: "Planning with team" } });
  expect(refused()).toBeTruthy();
  fireEvent.change(form.getByLabelText("Start time"), { target: { value: "16:30" } });
  expect(refused()).toBeTruthy();
  fireEvent.change(line, { target: { value: "Planning" } });
  expect(refused()).toBeNull();
  await act(async () => {});
});

it("never shows the warning on a calendar that can invite", async () => {
  const w = world(true);
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  const refused = () => form.queryByText("This calendar does not support invitations.");
  expect(refused()).toBeNull();
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), {
    target: { value: "Planning with team" },
  });
  expect(refused()).toBeNull();
  fireEvent.change(form.getByLabelText("Start time"), { target: { value: "16:30" } });
  expect(refused()).toBeNull();
  await act(async () => {});
});

it("offers to invite the person named in the title after another hour is picked", async () => {
  const w = world(true);
  const address = ["ben", "example.test"].join("@");
  w.put(
    "message",
    "from-ben",
    letter("from-ben", { from: { name: "Ben Arnold", address }, authVerdict: "pass" }),
  );
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  const offer = () => form.queryByRole("button", { name: "Ben Arnold", exact: true });
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Lunch with Ben" } });
  expect(offer()).toBeTruthy();
  fireEvent.change(form.getByLabelText("Start time"), { target: { value: "16:30" } });
  expect(offer()).toBeTruthy();
  await act(async () => {});
});
