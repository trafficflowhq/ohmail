/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { dayIn } from "./pick-day.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarAct, CalendarEventRecord, CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };
import dayDe from "../../messages/day.de.json" with { type: "json" };
import { letter } from "../reader/support/mail.js";
import { fakeWindow } from "../support/fake-window.js";
import {
  draftTimes,
  endDayOf,
  fieldsOfDraft,
  moveDraftStart,
  pickDraftEnd,
  startDraft,
  toggleDraftAllDay,
} from "../../src/calendar/event-draft.js";
import {
  calendarRecord,
  connectionRecord,
  mirror,
  mountFrame,
  setupPort,
  NONE,
  UPDATED,
  ZURICH,
} from "../calsetup/world.js";

const prefs: CalendarSettingsWire = {
  enabledAt: UPDATED,
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: null,
  dayToMinute: null,
  newEventsCalendarId: "personal",
};

function world() {
  const w = mirror(prefs);
  w.put("calendar_connection", "conn-1", connectionRecord());
  w.put("calendar", "cal-1", calendarRecord());
  w.put("calendar", "personal", calendarRecord({ id: "personal", name: "Personal" }));
  w.put("calendar", "limited", calendarRecord({ id: "limited", name: "Availability", access: "busy" }));
  w.put("calendar", "hidden", calendarRecord({ id: "hidden", name: "Hidden", shown: false }));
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

it("creates in the explicitly chosen writable calendar and keeps the words when it refuses", async () => {
  const w = world();
  const pressed: CalendarAct[] = [];
  w.port.press = async (act) => {
    pressed.push(act);
    return { key: "one-press" };
  };
  w.port.verdict = () => ({ kind: "refused", word: "calendar_read_only", details: null });
  mountFrame("#/cal/week/2026-11-16", w, NONE);
  fireEvent.click(screen.getByRole("button", { name: "New event" }));
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  expect(await form.findByText("Personal")).toBeTruthy();
  const choice = form.getByRole("button", { name: "Calendar" });
  choice.focus();
  fireEvent.click(choice);
  const menu = within(screen.getByRole("menu", { name: "Calendar" }));
  const selected = menu.getByRole("menuitemradio", { name: "Personal CalDAV" });
  expect(selected.getAttribute("aria-checked")).toBe("true");
  expect(menu.getByRole("menuitemradio", { name: "Studio CalDAV" })).toBeTruthy();
  expect(menu.queryByText("Hidden")).toBeNull();
  expect(menu.queryByText("Availability")).toBeNull();
  fireEvent.click(menu.getByText("Studio"));
  const title = form.getByRole("textbox", { name: "New event" });
  fireEvent.change(title, { target: { value: "Studio visit" } });
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(await form.findByText("You can only view this calendar.")).toBeTruthy();
  expect((title as HTMLInputElement).value).toBe("Studio visit");
  expect(pressed).toMatchObject([
    { kind: "calendar_event_create", calendarId: "cal-1", event: { title: "Studio visit" } },
  ]);
  act(() => w.put("calendar", "cal-1", calendarRecord({ access: "reader" })));
  expect((form.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
});

it("lists writable calendars together in the same account order as the side rail", async () => {
  const w = world();
  w.put(
    "calendar_connection",
    "older",
    connectionRecord({
      id: "older",
      provider: "google",
      createdAt: "2026-11-01T00:00:00Z",
    }),
  );
  w.put("calendar", "trips", calendarRecord({ id: "trips", name: "Trips", connectionId: "older" }));
  w.put("calendar", "house", calendarRecord({ id: "house", name: "House" }));
  w.put(
    "calendar",
    "birthdays",
    calendarRecord({
      id: "birthdays",
      name: "Birthdays",
      connectionId: "older",
    }),
  );
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.click(form.getByRole("button", { name: "Calendar" }));
  const menu = within(screen.getByRole("menu", { name: "Calendar" }));
  expect(menu.getAllByRole("menuitemradio")).toEqual([
    menu.getByRole("menuitemradio", { name: "Trips Google" }),
    menu.getByRole("menuitemradio", { name: "Birthdays Google" }),
    menu.getByRole("menuitemradio", { name: "Studio CalDAV" }),
    menu.getByRole("menuitemradio", { name: "Personal CalDAV" }),
    menu.getByRole("menuitemradio", { name: "House CalDAV" }),
  ]);
});

it("offers known guests immediately and accepts one from the keyboard after a search", () => {
  const w = world();
  const person = ["mara", "example.test"].join("@");
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  w.put(
    "message",
    "hello",
    letter("hello", { from: { name: "Mara Chen", address: person }, authVerdict: "pass" }),
  );
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("button", { name: "Invitees" }));
  const picker = within(screen.getByRole("dialog", { name: "Add invitees" }));
  const input = picker.getByRole("textbox", { name: "Name or address" });
  const found = picker.getByRole("menuitem", { name: /Mara Chen/ });
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(document.activeElement).toBe(found);
  input.focus();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(form.queryByRole("button", { name: /^Mara Chen/ })).toBeNull();
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "mar" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(form.getByRole("button", { name: /^Mara Chen/ })).toBeTruthy();
  expect(press).not.toHaveBeenCalled();
});

it("matches a known guest address without regard to case and keeps their name", () => {
  const w = world();
  const address = ["Mara", "Example.Test"].join("@");
  w.put("message", "hello", letter("hello", { from: { name: "Mara Chen", address }, authVerdict: "pass" }));
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("button", { name: "Invitees" }));
  const picker = within(screen.getByRole("dialog", { name: "Add invitees" }));
  const input = picker.getByRole("textbox", { name: "Name or address" });
  fireEvent.change(input, { target: { value: address.toUpperCase() } });
  expect(picker.getAllByRole("menuitem")).toEqual([picker.getByRole("menuitem", { name: /Mara Chen/ })]);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(form.getByRole("button", { name: /^Mara Chen/ })).toBeTruthy();
});

it("adds a typed address without a name nobody checked, which only a pick from the list carries", () => {
  const w = world();
  const address = ["carla", "example.test"].join("@");
  w.put(
    "message",
    "hello",
    letter("hello", { from: { name: "PayPal Service", address }, authVerdict: "unavailable" }),
  );
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("button", { name: "Invitees" }));
  const picker = within(screen.getByRole("dialog", { name: "Add invitees" }));
  const input = picker.getByRole("textbox", { name: "Name or address" });
  fireEvent.change(input, { target: { value: address } });
  expect(picker.getByRole("menuitem", { name: /PayPal Service/ })).toBeTruthy();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(form.queryByRole("button", { name: /PayPal Service/ })).toBeNull();
  expect(form.getByRole("button", { name: new RegExp(`^${address}`) })).toBeTruthy();
});

it("writes a pasted HTTPS call link through the existing CalDAV create", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Planning" } });
  fireEvent.click(form.getByRole("button", { name: "Video call" }));
  const link = form.getByRole("textbox", { name: "Call link" });
  const add = form.getByRole("button", { name: "Add" }) as HTMLButtonElement;
  fireEvent.change(link, { target: { value: "http://call.example.test/room" } });
  expect(add.disabled).toBe(true);
  fireEvent.change(link, { target: { value: "https://call.example.test/room" } });
  expect(press).not.toHaveBeenCalled();
  fireEvent.click(add);
  expect(press.mock.calls).toEqual([
    [
      expect.objectContaining({
        kind: "calendar_event_create",
        event: expect.objectContaining({ callLink: "https://call.example.test/room" }),
      }),
    ],
  ]);
  await act(async () => {});
});

it("says why a call link is not taken and takes one typed without https://", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Planning" } });
  fireEvent.click(form.getByRole("button", { name: "Video call" }));
  const link = form.getByRole("textbox", { name: "Call link" });
  const add = form.getByRole("button", { name: "Add" }) as HTMLButtonElement;
  fireEvent.change(link, { target: { value: "http://call.example.test/room" } });
  expect(add.disabled).toBe(true);
  expect(form.getByRole("status").textContent).toBe("A call link starts with https://");
  for (const word of ["standup", "meet/room", "call.example.1"]) {
    fireEvent.change(link, { target: { value: word } });
    expect(add.disabled).toBe(true);
    expect(form.getByRole("status").textContent).toBe("A call link starts with https://");
  }
  fireEvent.change(link, { target: { value: "call.example.test/room" } });
  expect(form.queryByRole("status")).toBeNull();
  fireEvent.click(add);
  expect(press.mock.calls).toEqual([
    [
      expect.objectContaining({
        kind: "calendar_event_create",
        event: expect.objectContaining({ callLink: "https://call.example.test/room" }),
      }),
    ],
  ]);
  await act(async () => {});
});

it.each(["desktop", "phone"] as const)(
  "adds the event and sends an invitation in one press on %s",
  async (size) => {
    const w = world();
    const press = vi.fn(async () => ({ key: "create" }));
    w.port.press = press;
    w.port.verdict = () => ({ kind: "taken", write: null });
    mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE, { window: fakeWindow(size) });
    const form = within(screen.getByRole("dialog", { name: "New event" }));
    await form.findByText("Personal");
    fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Planning" } });
    fireEvent.click(form.getByRole("button", { name: "Invitees" }));
    const picker = within(screen.getByRole("dialog", { name: "Add invitees" }));
    const address = ["Mara <mara", "example.test>"].join("@");
    fireEvent.change(picker.getByRole("textbox", { name: "Name or address" }), {
      target: { value: address },
    });
    fireEvent.click(picker.getByRole("menuitem", { name: /^Mara/ }));
    fireEvent.click(form.getByRole("button", { name: /^Mara/ }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Optional" }));
    expect(press).not.toHaveBeenCalled();
    const add = form.getByRole("button", { name: "Add and invite" });
    expect(add.querySelector("kbd")?.textContent).toBe("↵");
    fireEvent.click(add);
    expect(screen.queryByRole("dialog", { name: "Invite Mara" })).toBeNull();
    expect(press).toHaveBeenCalledTimes(1);
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_create",
        calendarId: "personal",
        event: expect.objectContaining({
          title: "Planning",
          invitees: [{ name: "Mara", address: ["mara", "example.test"].join("@"), role: "optional" }],
        }),
      }),
    );
    expect(await screen.findByRole("status", { name: "Invitation sent to Mara" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  },
);

it("shows the invitation recipient in the event panel", async () => {
  const w = world();
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  addDraftGuest(form);
  expect(form.getByText("Mara will receive an invitation.")).toBeTruthy();
});

it("returns to Add and sends nothing after the last invitee is removed", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Planning" } });
  addDraftGuest(form);
  expect(form.getByRole("button", { name: "Add and invite" })).toBeTruthy();
  fireEvent.click(form.getByRole("button", { name: "Remove Mara" }));
  expect(form.queryByText("Mara will receive an invitation.")).toBeNull();
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press).toHaveBeenCalledTimes(1);
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({ event: expect.objectContaining({ invitees: [] }) }),
  );
  await act(async () => {});
});

function iCloudDraft(autoSchedule?: true) {
  const w = world();
  w.put("calendar_connection", "conn-1", connectionRecord({ serverHost: "caldav.icloud.com" }));
  w.put("calendar", "personal", { ...calendarRecord({ id: "personal", name: "Personal" }), autoSchedule });
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  return w;
}

function addDraftGuest(form: ReturnType<typeof within>) {
  fireEvent.click(form.getByRole("button", { name: "Invitees" }));
  const picker = within(screen.getByRole("dialog", { name: "Add invitees" }));
  const input = picker.getByRole("textbox", { name: "Name or address" });
  fireEvent.change(input, { target: { value: ["Mara <mara", "example.test>"].join("@") } });
  fireEvent.keyDown(input, { key: "Enter" });
}

it("offers a personal event when iCloud has not advertised invitations", async () => {
  const w = iCloudDraft();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  expect(form.queryByRole("button", { name: "Invitees" })).toBeNull();
  const line = form.getByRole("textbox", { name: "New event" });
  const refused = () => form.queryByText("This calendar does not support invitations.");
  expect(refused()).toBeNull();
  // Said once a guest is named, not to everybody who writes an event.
  fireEvent.change(line, { target: { value: "Planning with Mara" } });
  expect(refused()).toBeTruthy();
  fireEvent.change(line, { target: { value: "Planning" } });
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({ event: expect.objectContaining({ invitees: [] }) }),
  );
  await act(async () => {});
});

it("names iCloud as the sender and reopens a refused draft with a way to save it without guests", async () => {
  const w = iCloudDraft(true);
  const watch = vi.fn<NonNullable<typeof w.port.watchCreate>>();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.watchCreate = watch;
  w.port.press = press;
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Planning" } });
  addDraftGuest(form);
  expect(form.getByText("iCloud sends the invitation.")).toBeTruthy();
  expect(form.getByText("Mara will receive an invitation.")).toBeTruthy();
  fireEvent.click(form.getByRole("button", { name: "Add and invite" }));
  await vi.waitFor(() => expect(watch).toHaveBeenCalledTimes(1));
  act(() =>
    watch.mock.calls[0]![2]({ kind: "refused", word: "invitees_unsupported", details: null }, "write"),
  );
  const reopen = await screen.findByRole("button", { name: "Reopen draft" });
  expect(screen.getByText("This calendar cannot send invitations.")).toBeTruthy();
  fireEvent.click(reopen);
  const reopened = within(await screen.findByRole("dialog", { name: "New event" }));
  expect(reopened.getByRole("textbox", { name: "New event" })).toHaveProperty("value", "Planning");
  expect(reopened.getByText("This calendar cannot send invitations.")).toBeTruthy();
  expect(reopened.queryByRole("button", { name: "Invitees" })).toBeNull();
  fireEvent.click(reopened.getByRole("button", { name: "Save without invitees" }));
  expect(press).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: "calendar_event_create",
      event: expect.objectContaining({ title: "Planning", invitees: [] }),
    }),
  );
  await act(async () => {});
});

it("saves a new event with the selected alert in place of the calendar default", async () => {
  const w = world();
  w.put(
    "calendar",
    "personal",
    calendarRecord({
      id: "personal",
      name: "Personal",
      defaultAlarms: [{ method: "notice", minutesBefore: 15 }],
    }),
  );
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Planning" } });
  fireEvent.click(form.getByRole("button", { name: "Alert" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "30 minutes before" }));
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({ alarms: [30] }),
    }),
  );
  await act(async () => {});
});

it("can remove an extra alert after switching the draft to a calendar that accepts one", async () => {
  const w = world();
  w.put("calendar_connection", "conn-work", connectionRecord({ id: "conn-work", provider: "microsoft" }));
  w.put("calendar", "work", calendarRecord({ id: "work", name: "Work", connectionId: "conn-work" }));
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Planning" } });
  fireEvent.click(form.getByRole("button", { name: "Alert" }));
  fireEvent.click(form.getByRole("button", { name: "Alert" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "15 minutes before" }));
  fireEvent.click(form.getByRole("button", { name: "and another" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "30 minutes before" }));
  fireEvent.click(form.getByRole("button", { name: "Calendar" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Work Microsoft 365" }));
  expect(form.getByRole("button", { name: "Add" })).toHaveProperty("disabled", true);
  fireEvent.click(form.getByRole("button", { name: "and another" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "None" }));
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      calendarId: "work",
      event: expect.objectContaining({ alarms: [15] }),
    }),
  );
  await act(async () => {});
});

it.each(["Pizza tomorrow", "Pizza morgen"])("saves %s as a whole day", async (title) => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new&slot=540-600", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: title } });
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({
        title: "Pizza",
        start: { kind: "date", value: "20261117" },
        end: { kind: "date", value: "20261118" },
      }),
    }),
  );
  await act(async () => {});
});

it.each([
  ["Dentist tomorrow 3pm", "Dentist", "15:00", "20261117T150000", null],
  ["Abholung morgen um 15 Uhr", "Abholung", "15:00", "20261117T150000", null],
])("fills a new event from the typed line %s", async (typed, title, clock, start, repeat) => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: typed } });
  expect(form.getByLabelText("Start time")).toHaveProperty("value", clock);
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({ title, start: expect.objectContaining({ value: start }), repeat }),
    }),
  );
  await act(async () => {});
});

it("keeps an explicit time after changing the parsed draft in the form", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), {
    target: { value: "Dentist tomorrow 3pm" },
  });
  fireEvent.change(form.getByLabelText("Start time"), { target: { value: "14:30" } });
  // The end moves along: the meeting keeps its hour.
  expect(form.getByLabelText("End time")).toHaveProperty("value", "15:30");
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({
        title: "Dentist",
        start: expect.objectContaining({ value: "20261117T143000" }),
        end: expect.objectContaining({ value: "20261117T153000" }),
      }),
    }),
  );
  await act(async () => {});
});

it("keeps words about recurrence in the entered title", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  const title = form.getByRole("textbox", { name: "New event" });
  fireEvent.change(title, { target: { value: "Dentist tomorrow 3pm weekly" } });
  fireEvent.change(form.getByLabelText("Start time"), { target: { value: "14:30" } });
  expect(title).toHaveProperty("value", "Dentist weekly");
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({
        title: "Dentist weekly",
        repeat: null,
        start: expect.objectContaining({ value: "20261117T143000" }),
        end: expect.objectContaining({ value: "20261117T153000" }),
      }),
    }),
  );
  await act(async () => {});
});

it("takes a place suggested by the account service and keeps its attribution with the rows", async () => {
  const w = world();
  const ask = vi.fn(async () => ({
    state: "ok",
    credit: "osm",
    places: [{ kind: "venue", first: "Library", second: "Central district", country: null, lat: 0, lon: 0 }],
  }));
  Object.assign(w.engine, { suggestPlaces: ask });
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE, { portal: true });
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.click(form.getByRole("button", { name: "Place" }));
  const place = form.getByLabelText("Place");
  fireEvent.change(place, { target: { value: "Li" } });
  expect(ask).not.toHaveBeenCalled();
  fireEvent.change(place, { target: { value: "Lib" } });
  const list = await screen.findByRole("listbox", { name: "Place suggestions" });
  expect(list.closest("[role=dialog]")).toBeNull();
  expect(list.closest(".oh-suggest-layer")?.parentElement).toBe(document.body);
  expect(ask).toHaveBeenCalledWith(
    { text: "Lib", lang: "en", home: "CH", near: { lat: 47.4, lon: 8.5 } },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(screen.getByText("© OpenStreetMap contributors")).toBeTruthy();
  fireEvent.click(within(list).getByRole("option", { name: /Lib\s*rary/ }));
  expect(place).toHaveProperty("value", "Library, Central district");
  expect(screen.queryByText("© OpenStreetMap contributors")).toBeNull();
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Planning" } });
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({ event: expect.objectContaining({ place: "Library, Central district" }) }),
  );
  await act(async () => {});
});

it.each(["off", "down"] as const)(
  "keeps a typed place when the account's suggestion service is %s",
  async (state) => {
    const w = world();
    const ask = vi.fn(async () => ({ state, places: [], credit: null }));
    Object.assign(w.engine, { suggestPlaces: ask });
    mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
    const form = within(screen.getByRole("dialog", { name: "New event" }));
    await form.findByText("Personal");
    fireEvent.click(form.getByRole("button", { name: "Place" }));
    const place = form.getByLabelText("Place");
    fireEvent.change(place, { target: { value: "The rooftop" } });
    await act(async () => {
      await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    });
    expect(screen.queryByRole("listbox", { name: "Place suggestions" })).toBeNull();
    if (state === "off")
      expect(
        form.queryByText("Place suggestions are unavailable. You can keep the place you typed."),
      ).toBeNull();
    else
      expect(
        await form.findByText("Place suggestions are unavailable. You can keep the place you typed."),
      ).toBeTruthy();
    expect(place).toHaveProperty("value", "The rooftop");
  },
);

it("keeps a new event open when Enter accepts a free-form place", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Planning" } });
  fireEvent.click(form.getByRole("button", { name: "Place" }));
  const place = form.getByRole("combobox", { name: "Place" });
  fireEvent.change(place, { target: { value: "Meeting room upstairs" } });
  await act(async () => {
    fireEvent.keyDown(place, { key: "Enter" });
  });
  expect(press).not.toHaveBeenCalled();
  expect(place).toHaveProperty("value", "Meeting room upstairs");
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({ event: expect.objectContaining({ place: "Meeting room upstairs" }) }),
  );
  await act(async () => {});
});

it("fills a run of whole days and its place from a typed line", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), {
    target: { value: "Makersfest 20.–22. Nov in Zürich" },
  });
  expect(form.getByRole("switch", { name: "All day" }).getAttribute("aria-checked")).toBe("true");
  expect(form.getByLabelText("Place")).toHaveProperty("value", "Zürich");
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({
        title: "Makersfest",
        start: { kind: "date", value: "20261120" },
        end: { kind: "date", value: "20261123" },
        place: "Zürich",
      }),
    }),
  );
  await act(async () => {});
});

it.each([false, true])("only includes a proposed guest if accepted (%s)", async (accept) => {
  const w = world();
  const contact = ["ben", "example.test"].join("@");
  w.put(
    "message",
    "from-ben",
    letter("from-ben", { from: { name: "Ben Arnold", address: contact }, authVerdict: "pass" }),
  );
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), {
    target: { value: "Lunch with Ben tomorrow 1pm" },
  });
  const proposal = form.getByRole("button", { name: "Ben Arnold", exact: true });
  expect(press).not.toHaveBeenCalled();
  if (accept) fireEvent.click(proposal);
  fireEvent.click(form.getByRole("button", { name: accept ? "Add and invite" : "Add" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({
        title: "Lunch with Ben",
        invitees: accept ? [{ address: contact, name: "Ben Arnold", role: "required" }] : [],
      }),
    }),
  );
  await act(async () => {});
});

it("reads a bare hour as a morning hour in a typed line", async () => {
  const w = world();
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Flight at 6" } });
  expect(form.getByLabelText("Start time")).toHaveProperty("value", "06:00");
});

it("passes through the calendar's own Microsoft alerts when they were never edited", async () => {
  const w = world();
  w.put("calendar_connection", "conn-1", connectionRecord({ provider: "microsoft" }));
  w.put(
    "calendar",
    "personal",
    calendarRecord({
      id: "personal",
      name: "Personal",
      defaultAlarms: [
        { method: "notice", minutesBefore: 15 },
        { method: "notice", minutesBefore: 30 },
      ],
    }),
  );
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Planning" } });
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({ event: expect.objectContaining({ alarms: [15, 30] }) }),
  );
  await act(async () => {});
});

it("puts an untitled draft with an explicit alert on Undo", async () => {
  const w = world();
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.click(form.getByRole("button", { name: "Alert" }));
  fireEvent.click(form.getByRole("button", { name: "Alert" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "15 minutes before" }));
  fireEvent.click(form.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(
    within(screen.getByRole("dialog", { name: "New event" })).getByText("15 minutes before"),
  ).toBeTruthy();
});

it("restores a guest on Undo and leaves the invitation unsent until Add and invite", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  const address = ["mara", "example.test"].join("@");
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const draft = () => within(screen.getByRole("dialog", { name: "New event" }));
  await draft().findByText("Personal");
  fireEvent.click(draft().getByRole("button", { name: "Invitees" }));
  const picker = within(screen.getByRole("dialog", { name: "Add invitees" }));
  fireEvent.change(picker.getByRole("textbox", { name: "Name or address" }), {
    target: { value: `Mara <${address}>` },
  });
  fireEvent.click(picker.getByRole("menuitem", { name: /^Mara/ }));
  fireEvent.click(draft().getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(draft().getByRole("button", { name: /^Mara/ })).toBeTruthy();
  expect(press).not.toHaveBeenCalled();
  fireEvent.change(draft().getByRole("textbox", { name: "New event" }), { target: { value: "Planning" } });
  expect(draft().getByText("Mara will receive an invitation.")).toBeTruthy();
  fireEvent.click(draft().getByRole("button", { name: "Add and invite" }));
  expect(press).toHaveBeenCalledTimes(1);
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({ invitees: [{ name: "Mara", address, role: "required" }] }),
    }),
  );
  await act(async () => {});
});

it("keeps the same submission while its receipt is pending", async () => {
  const w = world();
  let finish!: () => void;
  const started = vi.fn(async () => ({ key: "one" }));
  w.port.press = started;
  w.port.flush = () =>
    new Promise<void>((r) => {
      finish = r;
    });
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  const title = form.getByRole("textbox", { name: "New event" });
  fireEvent.change(title, { target: { value: "Planning" } });
  const add = form.getByRole("button", { name: "Add" });
  fireEvent.click(add);
  fireEvent.keyDown(title, { key: "Enter" });
  expect(started).toHaveBeenCalledTimes(1);
  await act(async () => {
    await Promise.resolve();
    finish();
  });
  expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
});

it("keeps an overnight event in the reader's time zone and applies the target calendar's reminders", () => {
  const draft = { ...startDraft("2026-11-16", 17 * 60), title: "Late firing", from: "22:00", to: "01:30" };
  const cal = calendarRecord({ defaultAlarms: [{ method: "notice", minutesBefore: 15 }] });
  expect(fieldsOfDraft(draft, cal, ZURICH)).toMatchObject({
    start: { kind: "zoned", value: "20261116T220000", zone: ZURICH },
    end: { kind: "zoned", value: "20261117T013000", zone: ZURICH },
    alarms: [15],
  });
  expect(fieldsOfDraft({ ...draft, allDay: true }, cal, ZURICH)).toMatchObject({
    start: { kind: "date", value: "20261116" },
    end: { kind: "date", value: "20261117" },
  });
  expect(fieldsOfDraft({ ...draft, from: "28:00" }, cal, ZURICH)).toBeNull();
});

it("starts a new whole-day event with the calendar's whole-day reminders where it keeps the two kinds apart", () => {
  const draft = { ...startDraft("2026-11-16", 9 * 60), title: "Kiln rest" };
  const notice = (minutesBefore: number) => ({ method: "notice" as const, minutesBefore });
  // Kept apart, each kind has its own list; `defaultAlarms` holds only what both share, for a build that knows one list.
  const apart = calendarRecord({
    defaultAlarms: [],
    defaultTimedAlarms: [notice(15)],
    defaultDayAlarms: [notice(900)],
  });
  expect(fieldsOfDraft(draft, apart, ZURICH)?.alarms).toEqual([15]);
  expect(fieldsOfDraft({ ...draft, allDay: true }, apart, ZURICH)?.alarms).toEqual([900]);
  // A calendar that names a timed reminder and none for a whole day gives a whole day none.
  const timedOnly = calendarRecord({
    defaultAlarms: [],
    defaultTimedAlarms: [notice(15)],
    defaultDayAlarms: [],
  });
  expect(fieldsOfDraft(draft, timedOnly, ZURICH)?.alarms).toEqual([15]);
  expect(fieldsOfDraft({ ...draft, allDay: true }, timedOnly, ZURICH)?.alarms).toEqual([]);
  // And one that names a reminder for a whole day only gives an event at a time none.
  const dayOnly = calendarRecord({
    defaultAlarms: [],
    defaultTimedAlarms: [],
    defaultDayAlarms: [notice(900)],
  });
  expect(fieldsOfDraft(draft, dayOnly, ZURICH)?.alarms).toEqual([]);
  expect(fieldsOfDraft({ ...draft, allDay: true }, dayOnly, ZURICH)?.alarms).toEqual([900]);
  // A calendar with one list (every calendar before the two kinds were read apart) gives it to both, as before.
  const one = calendarRecord({ defaultAlarms: [notice(15)] });
  expect(fieldsOfDraft({ ...draft, allDay: true }, one, ZURICH)?.alarms).toEqual([15]);
  // The reminder the person chose stands.
  expect(fieldsOfDraft({ ...draft, allDay: true, alarms: [30] }, apart, ZURICH)?.alarms).toEqual([30]);
});

it("recovers the words and the chosen calendar after closing a new draft", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16", w, NONE);
  fireEvent.click(screen.getByRole("button", { name: "New event" }));
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  fireEvent.click(form.getByRole("button", { name: "Calendar" }));
  fireEvent.click(within(screen.getByRole("menu", { name: "Calendar" })).getByText("Studio"));
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Studio visit" } });
  fireEvent.click(form.getByRole("button", { name: "Close" }));
  expect(screen.getByText("Discarded")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  const restored = within(await screen.findByRole("dialog", { name: "New event" }));
  expect(restored.getByDisplayValue("Studio visit")).toBeTruthy();
  expect(restored.getByRole("button", { name: "Calendar" }).textContent).toBe("Studio");
  expect(press).not.toHaveBeenCalled();
});

it.each(["Escape", "Cancel"] as const)(
  "gives the focus back to New event when the editor closes by %s",
  async (way) => {
    mountFrame("#/cal/week/2026-11-16", world(), NONE);
    const opener = screen.getByRole("button", { name: "New event" });
    opener.focus();
    fireEvent.click(opener);
    const form = within(await screen.findByRole("dialog", { name: "New event" }));
    const title = form.getByRole("textbox", { name: "New event" });
    expect(document.activeElement).toBe(title);
    if (way === "Escape") fireEvent.keyDown(title, { key: "Escape" });
    else fireEvent.click(form.getByRole("button", { name: "Cancel" }));
    await act(async () => undefined);
    expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "New event" }));
  },
);

it("gives the focus to New event when the editor opened by the key closes, though nothing had the focus", async () => {
  mountFrame("#/cal/week/2026-11-16", world(), NONE);
  expect(document.activeElement).toBe(document.body);
  fireEvent.keyDown(document.body, { key: "c" });
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  fireEvent.keyDown(form.getByRole("textbox", { name: "New event" }), { key: "Escape" });
  await act(async () => undefined);
  expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "New event" }));
});

it("recovers an unfinished new event after the page is remounted", async () => {
  const w = world();
  const first = mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), {
    target: { value: "Model recovery" },
  });
  first.unmount();

  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const restored = within(await screen.findByRole("dialog", { name: "New event" }));
  expect(restored.getByDisplayValue("Model recovery")).toBeTruthy();
});

it("takes the hour that is pressed, with the words of an event left unfinished at another one", async () => {
  const w = world();
  const opened = async (address: string) => {
    const frame = mountFrame(address, w, NONE);
    const form = within(await screen.findByRole("dialog", { name: "New event" }));
    const said = () => ({
      title: form.getByRole<HTMLInputElement>("textbox", { name: "New event" }).value,
      from: form.getByRole<HTMLInputElement>("textbox", { name: "Start time" }).value,
      to: form.getByRole<HTMLInputElement>("textbox", { name: "End time" }).value,
    });
    return { frame, form, said };
  };
  const left = await opened("#/cal/day/2026-11-16?panel=new&slot=1200-1260");
  fireEvent.change(left.form.getByRole("textbox", { name: "New event" }), { target: { value: "Lunch" } });
  fireEvent.change(left.form.getByRole("textbox", { name: "Start time" }), { target: { value: "20:30" } });
  left.frame.unmount();

  // The same page again keeps the hour that was typed.
  const again = await opened("#/cal/day/2026-11-16?panel=new&slot=1200-1260");
  expect(again.said()).toEqual({ title: "Lunch", from: "20:30", to: "21:30" });
  again.frame.unmount();

  const pressed = await opened("#/cal/day/2026-11-18?panel=new&slot=600-660");
  expect(pressed.said()).toEqual({ title: "Lunch", from: "10:00", to: "11:00" });
  expect(pressed.form.getAllByText(/18 Nov/).length).toBeGreaterThan(0);
  pressed.frame.unmount();

  // New event names no hour: what was left comes back as it was.
  const plain = await opened("#/cal/day/2026-11-20?panel=new");
  expect(plain.said()).toEqual({ title: "Lunch", from: "10:00", to: "11:00" });
});

it("a day pressed over an all-day event left unfinished ends on that day once it shows times", async () => {
  const w = world();
  const open = async (address: string) => {
    const frame = mountFrame(address, w, NONE);
    return { frame, form: within(await screen.findByRole("dialog", { name: "New event" })) };
  };
  const ends = async (address: string): Promise<string> => {
    const { frame, form } = await open(address);
    fireEvent.click(form.getByRole("switch", { name: "All day" }));
    const said = form.getByRole("button", { name: "End date" }).textContent ?? "";
    frame.unmount();
    return said;
  };
  const day = "#/cal/month/2026-11-16?panel=new&slot=date-2026-11-18";
  const alone = await ends(day);
  localStorage.clear();

  // Up to midnight, then the whole day: the time it ended at is remembered with it.
  const left = await open("#/cal/week/2026-11-16?panel=new&slot=1320-1440");
  fireEvent.change(left.form.getByRole("textbox", { name: "New event" }), { target: { value: "Party" } });
  fireEvent.click(left.form.getByRole("switch", { name: "All day" }));
  left.frame.unmount();
  expect(await ends(day)).toBe(alone);
});

it("shows the overnight end date, opens its picker and refuses equal times", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Late firing" } });
  fireEvent.change(form.getByRole("textbox", { name: "Start time" }), { target: { value: "22:00" } });
  const end = form.getByRole("textbox", { name: "End time" });
  expect(end).toHaveProperty("value", "23:00");
  fireEvent.change(end, { target: { value: "22:00" } });
  const add = form.getByRole<HTMLButtonElement>("button", { name: "Add" });
  expect(add.disabled).toBe(true);
  fireEvent.change(end, { target: { value: "01:00" } });
  const endDate = form.getByRole("button", { name: "End date" });
  expect(endDate.textContent).toBe("Tue 17 Nov");
  fireEvent.click(endDate);
  const picker = within(screen.getByRole("dialog", { name: "End date" }));
  fireEvent.click(dayIn(picker.getByRole("grid"), "2026-11-19"));
  await act(async () => fireEvent.click(add));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_create",
      event: expect.objectContaining({ end: expect.objectContaining({ value: "20261119T010000" }) }),
    }),
  );
});

it("opens a keyboard-first time list from both fields and keeps the end duration visible", async () => {
  mountFrame("#/cal/week/2026-11-16?panel=new", world(), NONE);
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  const start = form.getByRole<HTMLInputElement>("textbox", { name: "Start time" });
  fireEvent.click(start);
  const picker = within(screen.getByRole("dialog", { name: "Start time" }));
  expect(picker.getByRole("option", { name: "09:00" })).toBeTruthy();
  fireEvent.change(start, { target: { value: "9pm" } });
  expect(picker.getByRole("option", { name: "21:00" })).toBeTruthy();
  expect(picker.queryByRole("option", { name: "09:00" })).toBeNull();
  fireEvent.change(start, { target: { value: "9" } });
  expect(picker.getByRole("option", { name: "09:00" })).toBeTruthy();
  fireEvent.keyDown(start, { key: "ArrowDown" });
  expect(start.value).toBe("09:15");
  fireEvent.keyDown(start, { key: "Enter" });
  expect(screen.queryByRole("dialog", { name: "Start time" })).toBeNull();
  const end = form.getByRole<HTMLInputElement>("textbox", { name: "End time" });
  fireEvent.click(end);
  const endPicker = within(screen.getByRole("dialog", { name: "End time" }));
  expect(endPicker.getByRole("option", { name: "10:15 · 1 h" })).toBeTruthy();
  fireEvent.keyDown(end, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "End time" })).toBeNull();
});

it.each(["en", "de"] as const)("lists exact end times and identifies tomorrow in %s", async (locale) => {
  const german = locale === "de";
  mountFrame("#/cal/week/2026-12-04?panel=new&slot=1155-1215", world(), NONE, {
    locale,
    words: german ? { ...calendarDe, ...dayDe } : {},
  });
  const label = german ? calendarDe.calendar.create.to : "End time";
  const field = await screen.findByRole<HTMLInputElement>("textbox", { name: label });
  expect(field.value).toBe("20:15");
  fireEvent.click(field);
  const times = within(screen.getByRole("dialog", { name: label }));
  const rows = times.getAllByRole("option");
  expect(times.getByRole("option", { selected: true }).textContent).toBe(
    field.value + (german ? " · 1 Std." : " · 1 h"),
  );
  expect(rows).toHaveLength(95);
  const expected = german
    ? [
        "19:30 · 15 Min.",
        "19:45 · 30 Min.",
        "20:00 · 45 Min.",
        "20:15 · 1 Std.",
        "20:30 · 1 Std. 15 Min.",
        "20:45 · 1 Std. 30 Min.",
      ]
    : [
        "19:30 · 15 min",
        "19:45 · 30 min",
        "20:00 · 45 min",
        "20:15 · 1 h",
        "20:30 · 1 h 15 min",
        "20:45 · 1 h 30 min",
      ];
  expect(rows.slice(0, 6)).toEqual(expected.map((name) => times.getByRole("option", { name })));
  const midnight = times.getByRole("option", {
    name: german ? "00:00 · nächster Tag · 4 Std. 45 Min." : "00:00 · next day · 4 h 45 min",
  });
  fireEvent.click(midnight);
  expect(
    screen.getByRole("button", { name: german ? calendarDe.calendar.create.endDate : "End date" })
      .textContent,
  ).toContain("5");
});

it.each([
  ["Back", "#/cal/week/2026-11-16"],
  ["another place", "#/cal/month/2026-11-16"],
])("recovers a new draft after leaving by %s", async (_name, destination) => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  const { address } = mountFrame("#/cal/week/2026-11-16", w, NONE);
  fireEvent.click(screen.getByRole("button", { name: "New event" }));
  const editor = within(screen.getByRole("dialog", { name: "New event" }));
  await editor.findByText("Personal");
  fireEvent.click(editor.getByRole("button", { name: "Calendar" }));
  fireEvent.click(within(screen.getByRole("menu", { name: "Calendar" })).getByText("Studio"));
  fireEvent.change(editor.getByRole("textbox", { name: "New event" }), {
    target: { value: "Glaze order" },
  });

  act(() => address.visit(destination));
  expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
  expect(screen.getByText("Discarded")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  const restored = within(await screen.findByRole("dialog", { name: "New event" }));
  expect(restored.getByDisplayValue("Glaze order")).toBeTruthy();
  expect(restored.getByRole("button", { name: "Calendar" }).textContent).toBe("Studio");
  expect(press).not.toHaveBeenCalled();
});

it.each([
  ["click", 600, 600, "10:00", "11:00"],
  ["drag", 610, 682, "10:15", "11:15"],
])("opens a draft for an empty Day slot by %s", async (_gesture, down, up, from, to) => {
  mountFrame("#/cal/day/2026-11-16", world(), NONE);
  const column = screen.getByRole("group", { name: /16 November/ });
  vi.spyOn(column, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ width: 120, height: 1440 }));
  const hours = column.closest("[data-today-scroll]")!;
  vi.spyOn(hours, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ width: 120, height: 900 }));
  const pointer = (target: EventTarget, type: string, y: number) =>
    fireEvent(
      target,
      Object.assign(new MouseEvent(type, { bubbles: true, clientX: 30, clientY: y }), {
        pointerId: 1,
        isPrimary: true,
      }),
    );
  Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [column] });
  try {
    pointer(column, "pointerdown", down);
    pointer(document, "pointerup", up);
  } finally {
    Reflect.deleteProperty(document, "elementsFromPoint");
  }
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  expect(form.getByDisplayValue(from)).toBeTruthy();
  expect(form.getByDisplayValue(to)).toBeTruthy();
});

it("opens a new draft by keyboard and uses the selected empty hour", async () => {
  mountFrame("#/cal/week/2026-11-16", world(), NONE);
  fireEvent.keyDown(document.body, { key: "c" });
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("button", { name: "Cancel" }));
  fireEvent.keyDown(document.body, { key: "ArrowDown" });
  fireEvent.keyDown(document.body, { key: "ArrowDown" });
  fireEvent.keyDown(document.body, { key: "Enter" });
  const slot = within(await screen.findByRole("dialog", { name: "New event" }));
  expect(slot.getByDisplayValue("10:00")).toBeTruthy();
  expect(slot.getByDisplayValue("11:00")).toBeTruthy();
});

it("offers a writable calendar when the preferred one is view-only", async () => {
  const w = world();
  w.put("calendar", "personal", calendarRecord({ id: "personal", name: "Personal", access: "reader" }));
  mountFrame("#/cal/week/2026-11-16", w, NONE);
  fireEvent.click(screen.getByRole("button", { name: "New event" }));
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  expect(await form.findByText("You can only view this calendar.")).toBeTruthy();
  expect(form.getByRole("button", { name: "Calendar" }).textContent).toBe("Studio");
});

it("keeps the next date when a selected slot ends at midnight", () => {
  const draft = { ...startDraft("2026-11-16", 9 * 60, "0-1440"), title: "Open studio" };
  expect(fieldsOfDraft(draft, calendarRecord(), ZURICH)).toMatchObject({
    start: { value: "20261116T000000" },
    end: { value: "20261117T000000" },
  });
});

const openDraft = (entry: "button" | "keyboard") => {
  if (entry === "button") fireEvent.click(screen.getByRole("button", { name: "New event" }));
  else fireEvent.keyDown(document.body, { key: "c" });
  return within(screen.getByRole("dialog", { name: "New event" }));
};

it.each([
  {
    entry: "button",
    timeZone: ZURICH,
    before: "2026-11-20T22:59:50Z",
    now: "2026-11-20T23:00:10Z",
    date: "Sat 21 Nov",
    from: "01:00",
  },
  {
    entry: "keyboard",
    timeZone: "America/Los_Angeles",
    before: "2026-11-21T07:59:50Z",
    now: "2026-11-21T08:00:10Z",
    date: "Sat 21 Nov",
    from: "01:00",
  },
  {
    entry: "keyboard",
    timeZone: ZURICH,
    before: "2026-11-21T22:48:00Z",
    now: "2026-11-21T22:48:00Z",
    date: "Sat 21 Nov",
    from: "23:00",
  },
  {
    entry: "button",
    timeZone: "America/Los_Angeles",
    before: "2026-11-22T07:48:00Z",
    now: "2026-11-22T07:48:00Z",
    date: "Sat 21 Nov",
    from: "23:00",
  },
] as const)(
  "opens by $entry on the local date in $timeZone at $now",
  ({ entry, timeZone, before, now, date, from }) => {
    vi.setSystemTime(new Date(before));
    mountFrame("#/cal/week", world(), NONE, { timeZone });
    // The new-event action can run before the calendar's next minute tick.
    vi.setSystemTime(new Date(now));
    const form = openDraft(entry);
    expect(form.getByRole("button", { name: "Event date" }).textContent).toBe(date);
    expect(form.getByRole<HTMLInputElement>("textbox", { name: "Start time" }).value).toBe(from);
  },
);

it.each(["button", "keyboard"] as const)("opens by %s at the next hour on a selected day", (entry) => {
  vi.setSystemTime(new Date("2026-11-21T13:42:00Z"));
  mountFrame("#/cal/week/2026-11-20", world(), NONE);
  const form = openDraft(entry);
  expect(form.getByRole("button", { name: "Event date" }).textContent).toBe("Fri 20 Nov");
  expect(form.getByDisplayValue("15:00")).toBeTruthy();
});

it("opens today's draft after saving on the previous day from an undated calendar", async () => {
  vi.setSystemTime(new Date("2026-11-20T13:42:00Z"));
  const w = world();
  w.port.press = async () => ({ key: "create" });
  mountFrame("#/cal/week", w, NONE);
  const yesterday = openDraft("button");
  fireEvent.change(yesterday.getByRole("textbox", { name: "New event" }), {
    target: { value: "Workshop" },
  });
  await act(async () => fireEvent.click(yesterday.getByRole("button", { name: "Add" })));
  expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();

  vi.setSystemTime(new Date("2026-11-21T13:42:00Z"));
  const today = openDraft("keyboard");
  expect(today.getByRole("button", { name: "Event date" }).textContent).toBe("Sat 21 Nov");
  expect(today.getByDisplayValue("15:00")).toBeTruthy();
});

it.each([
  ["2026-03-29", "02:30", /clock change skips/i, true],
  ["2026-10-25", "02:30", /first occurrence/i, false],
] as const)("explains the clock change when creating on %s", async (day, end, message, disabled) => {
  const morning = new Date(day);
  morning.setUTCHours(9);
  vi.setSystemTime(morning);
  mountFrame(`#/cal/week/${day}?panel=new`, world(), NONE);
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  for (const [name, value] of [
    ["New event", "Workshop"],
    ["Start time", "01:30"],
    ["End time", end],
  ]) {
    fireEvent.change(form.getByRole("textbox", { name }), { target: { value } });
  }
  expect(form.getByText(message)).toBeTruthy();
  expect(form.getByRole<HTMLButtonElement>("button", { name: "Add" }).disabled).toBe(disabled);
});

it("shows full addresses while choosing guests and leaves unsent guests without an answer", () => {
  const w = world();
  const address = ["fern", "example.com"].join("@");
  w.put("message", "guest", letter("guest", { from: { name: "Fern Pike", address }, authVerdict: "pass" }));
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("button", { name: "Invitees" }));
  const suggestion = screen.getByRole("menuitem", { name: /Fern Pike/ });
  expect.soft(suggestion.textContent).toContain(address);
  fireEvent.click(suggestion);
  const chip = form.getByRole("button", { name: /^Fern Pike/ });
  expect.soft(chip.textContent).toContain(address);
  expect(chip.textContent).not.toContain("no answer");
});

it("saves the custom repeat shown in the event card", async () => {
  const w = world();
  w.put(
    "calendar_connection",
    "conn-1",
    connectionRecord({ repeatShapes: ["weekly/never", "weeks_on_days/never"] }),
  );
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Sketch group" } });
  fireEvent.click(form.getByRole("button", { name: "Repeat" }));
  fireEvent.click(screen.getByText("Custom…"));
  fireEvent.change(screen.getByRole("spinbutton", { name: "Every" }), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Thursday" }));
  expect(screen.getByText("Every 2 weeks on Monday and Thursday")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  await vi.waitFor(() =>
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        repeatSelected: true,
        event: expect.objectContaining({ repeat: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH" }),
      }),
    ),
  );
});

it.each(["google", "microsoft", "caldav"] as const)("offers custom Repeat on %s", (provider) => {
  const w = world();
  w.put(
    "calendar_connection",
    "conn-1",
    connectionRecord({ provider, repeatShapes: ["weeks_on_days/never"] }),
  );
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("button", { name: "Repeat" }));
  fireEvent.click(screen.getByText("Custom…"));
  fireEvent.change(screen.getByRole("spinbutton", { name: "Every" }), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "Thursday" }));
  expect(screen.getByText("Every 3 weeks on Monday and Thursday")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Done" }).disabled).toBe(false);
});

it("keeps the event draft open when Microsoft cannot keep a monthly date", () => {
  const w = world();
  w.put(
    "calendar_connection",
    "conn-1",
    connectionRecord({ provider: "microsoft", repeatShapes: ["monthly_by_date/never"] }),
  );
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-12-31?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("button", { name: "Repeat" }));
  fireEvent.click(screen.getByText("Every month on the 31st"));
  expect(screen.getByText("This calendar cannot keep this repeat rule.")).toBeTruthy();
  expect(form.getByRole("button", { name: "Repeat", exact: true })).toBeTruthy();
  expect(press).not.toHaveBeenCalled();
});

it("explains an unproven calendar when Repeat is opened", async () => {
  const w = world();
  w.put("calendar_connection", "conn-1", connectionRecord({ provider: "microsoft" }));
  mountFrame("#/cal/week/2026-11-16", w, NONE);
  fireEvent.click(screen.getByRole("button", { name: "New event" }));
  fireEvent.click(screen.getByRole("button", { name: "Repeat", exact: true }));
  expect(screen.queryByText("This calendar cannot repeat events yet.")).toBeTruthy();
  expect(screen.queryByText("Every day")).toBeNull();
});

it("keeps the last place rows while a newer prefix is answered and takes a foreign address with its country", async () => {
  const w = world();
  const rows = {
    state: "ok",
    credit: "osm",
    places: [
      { kind: "address", first: "Cedar Road 12", second: "8000 Cedar", country: "CH", lat: 0, lon: 0 },
      { kind: "address", first: "Cedar Road 12", second: "79000 Cedar", country: "DE", lat: 0, lon: 0 },
    ],
  };
  let superseded!: (answer: { state: string; places: []; credit: null }) => void;
  const ask = vi
    .fn()
    .mockResolvedValueOnce(rows)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          superseded = resolve;
        }),
    )
    .mockResolvedValueOnce({ state: "busy", places: [], credit: null })
    .mockResolvedValue(rows);
  Object.assign(w.engine, { suggestPlaces: ask });
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("button", { name: "Place" }));
  const place = form.getByLabelText("Place");
  fireEvent.change(place, { target: { value: "Ced" } });
  const list = await screen.findByRole("listbox", { name: "Place suggestions" });
  const [local, foreign] = within(list).getAllByRole("option");
  expect(local!.textContent).toContain("8000 Cedar");
  expect(local!.textContent).not.toContain("Switzerland");
  expect(foreign!.textContent).toContain("79000 Cedar, Germany");
  fireEvent.change(place, { target: { value: "Ceda" } });
  await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(list.getAttribute("aria-busy")).toBe("true"));
  expect(within(list).getAllByRole("option")).toHaveLength(2);
  fireEvent.change(place, { target: { value: "Cedar" } });
  await act(async () => superseded({ state: "down", places: [], credit: null }));
  expect(screen.queryByText(/Place suggestions are unavailable/)).toBeNull();
  await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(3));
  fireEvent.change(place, { target: { value: "Cedar Road" } });
  await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(4));
  await vi.waitFor(() => {
    const results = within(screen.getByRole("listbox", { name: "Place suggestions" }));
    expect(results.getAllByRole("option")[1]?.textContent).toContain("79000 Cedar, Germany");
  });
  fireEvent.keyDown(place, { key: "ArrowUp" });
  fireEvent.keyDown(place, { key: "Enter" });
  expect(place).toHaveProperty("value", "Cedar Road 12, 79000 Cedar, Germany");
});

it("keeps one retry budget when the first lookup returns busy", async () => {
  const w = world();
  let photonCalls = 0;
  const ask = vi.fn(async () => {
    photonCalls += 1;
    if (photonCalls === 1) return { state: "busy", places: [], credit: null };
    // The next request would encounter a transient error and exhaust the server's retry budget.
    photonCalls += 1;
    return { state: "ok", places: [], credit: null };
  });
  Object.assign(w.engine, { suggestPlaces: ask });
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("button", { name: "Place" }));
  fireEvent.change(form.getByLabelText("Place"), { target: { value: "Cedar" } });
  await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 1150)));
  expect(photonCalls).toBeLessThanOrEqual(2);
  expect(ask).toHaveBeenCalledTimes(1);
});

it.each([
  [
    "#/cal/week/2026-10-24?panel=new&slot=1350-3480",
    { kind: "zoned", value: "20261024T223000", zone: "Europe/Zurich" },
    { kind: "zoned", value: "20261026T100000", zone: "Europe/Zurich" },
  ],
  [
    "#/cal/month/2026-10-24?panel=new&slot=date-2026-10-26",
    { kind: "date", value: "20261024" },
    { kind: "date", value: "20261027" },
  ],
])(
  "writes both endpoints of a selected range across the October clock change",
  async (address, start, end) => {
    const w = world();
    const press = vi.fn(async () => ({ key: "create" }));
    w.port.press = press;
    mountFrame(address, w, NONE);
    const form = within(screen.getByRole("dialog", { name: "New event" }));
    await form.findByText("Personal");
    fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Away" } });
    fireEvent.click(form.getByRole("button", { name: "Add" }));
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_create",
        event: expect.objectContaining({ start, end }),
      }),
    );
    await act(async () => {});
  },
);

it.each(["day", "week", "month", "year"])(
  "saves and discards a new event without leaving %s",
  async (view) => {
    const w = world();
    w.port.press = async () => ({ key: "create" });
    const home = `#/cal/${view}/2026-11-16`;
    const { address } = mountFrame(home, w, NONE);
    for (const action of ["Cancel", "Add"]) {
      fireEvent.click(screen.getByRole("button", { name: "New event" }));
      const form = within(await screen.findByRole("dialog", { name: "New event" }));
      fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Trip" } });
      await act(async () => fireEvent.click(form.getByRole("button", { name: action })));
      expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
      expect(address.read()).toBe(home);
    }
  },
);

it("offers the end date before a timed event crosses midnight", async () => {
  mountFrame("#/cal/week/2026-11-16?panel=new", world(), NONE);
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("button", { name: "End date" }));
  const picker = screen.getByRole("dialog", { name: "End date" });
  fireEvent.click(dayIn(picker, "2026-11-18"));
  expect(form.getByText("2 days, 1 hour")).toBeTruthy();
});

it.each([
  ["2026-11-20", 3540, "Europe/Zurich", "1 day, 17 hours"],
  ["2026-10-24", 1740, "Europe/Zurich", "12 hours"],
  ["2026-10-24", 1740, "UTC", "11 hours"],
])("shows the elapsed length across midnight from %s in %s", async (day, end, zone, duration) => {
  mountFrame(`#/cal/week/${day}?panel=new&slot=1080-${end}`, world(), NONE, { timeZone: zone });
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  expect(form.getByText(duration)).toBeTruthy();
});

it("keeps both selected days when showing times and moves a range with its start", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/month/2026-11-16?panel=new&slot=date-2026-11-18", w, NONE);
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("switch", { name: "All day" }));
  const end = form.getByRole("button", { name: "End date" });
  expect(end.textContent).toMatch(/18/);
  const from = (form.getByRole("textbox", { name: "Start time" }) as HTMLInputElement).value;
  const to = (form.getByRole("textbox", { name: "End time" }) as HTMLInputElement).value;
  fireEvent.click(form.getByRole("button", { name: "Event date" }));
  fireEvent.click(dayIn(screen.getByRole("dialog", { name: "Event date" }), "2026-11-20"));
  expect(end.textContent).toMatch(/22/);
  expect(form.getByRole("textbox", { name: "Start time" })).toHaveProperty("value", from);
  expect(form.getByRole("textbox", { name: "End time" })).toHaveProperty("value", to);
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Trip" } });
  await act(async () => fireEvent.click(form.getByRole("button", { name: "Add" })));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({
        start: expect.objectContaining({ value: `20261120T${from}00`.replace(":", "") }),
        end: expect.objectContaining({ value: `20261122T${to}00`.replace(":", "") }),
      }),
    }),
  );
});

it("anchors a new event to the Month cell without navigating the month", async () => {
  const home = "#/cal/month/2026-11-16";
  const { address } = mountFrame(home, world(), NONE);
  const cell = document.querySelector<HTMLElement>('.oh-mo-cell[data-cal-drop-day="2026-11-20"]')!;
  fireEvent.click(cell);
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  expect(form.getByRole("button", { name: "Event date" }).textContent).toBe("Fri 20 Nov");
  expect(address.read().split("?")[0]).toBe(home);
  fireEvent.click(form.getByRole("button", { name: "Cancel" }));
  expect(address.read()).toBe(home);
});

it("keeps the elapsed time through partial keyboard edits and corrects an earlier end date", async () => {
  mountFrame("#/cal/week/2026-11-20?panel=new&slot=1080-3540", world(), NONE);
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  const start = form.getByRole("textbox", { name: "Start time" });
  const end = form.getByRole("textbox", { name: "End time" });
  fireEvent.change(start, { target: { value: "2" } });
  fireEvent.change(start, { target: { value: "20:00" } });
  expect(end).toHaveProperty("value", "13:00");
  expect(form.getByText("1 day, 17 hours")).toBeTruthy();
  fireEvent.click(form.getByRole("button", { name: "End date" }));
  const picker = screen.getByRole("dialog", { name: "End date" });
  fireEvent.click(dayIn(picker, "2026-11-19"));
  expect(form.getByRole("button", { name: "End date" }).textContent).toBe("Fri 20 Nov");
  expect(end).toHaveProperty("value", "21:00");
});

it("keeps a trip's elapsed time when correcting a start in the spring clock gap", async () => {
  mountFrame("#/cal/week/2026-03-29?panel=new&slot=90-1650", world(), NONE);
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Spring trip" } });
  const start = form.getByRole("textbox", { name: "Start time" });
  const end = form.getByRole("textbox", { name: "End time" });
  expect(form.getByText("1 day, 1 hour")).toBeTruthy();
  fireEvent.change(start, { target: { value: "02:30" } });
  expect(form.getByRole<HTMLButtonElement>("button", { name: "Add" }).disabled).toBe(true);
  fireEvent.change(start, { target: { value: "03:30" } });
  expect(end).toHaveProperty("value", "04:30");
  expect(form.getByText("1 day, 1 hour")).toBeTruthy();
  expect(form.getByRole<HTMLButtonElement>("button", { name: "Add" }).disabled).toBe(false);
});

it("keeps an exact trip end in the second repeated hour", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-10-24?panel=new&slot=1410-1650", w, NONE);
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Night shift" } });
  const start = form.getByRole("textbox", { name: "Start time" });
  expect(form.getByText("5 hours")).toBeTruthy();
  fireEvent.change(start, { target: { value: "22:30" } });
  expect(form.getByLabelText("End time")).toHaveProperty("value", "02:30");
  expect(form.getByText("5 hours")).toBeTruthy();
  const add = form.getByRole<HTMLButtonElement>("button", { name: "Add" });
  expect(add.disabled).toBe(false);
  fireEvent.change(start, { target: { value: "23:30" } });
  expect(form.getByLabelText("End time")).toHaveProperty("value", "03:30");
  fireEvent.change(start, { target: { value: "22:30" } });
  await act(async () => fireEvent.click(add));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({
        start: { kind: "zoned", value: "20261024T223000", zone: "Europe/Zurich" },
        end: { kind: "instant", value: "20261025T013000Z" },
      }),
    }),
  );
});

it("keeps the corrected end in the second repeated hour when selecting the start day", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-10-25?panel=new&slot=150-1530", w, NONE);
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Night shift" } });
  fireEvent.click(form.getByRole("button", { name: "End date" }));
  const picker = screen.getByRole("dialog", { name: "End date" });
  fireEvent.click(dayIn(picker, "2026-10-25"));
  expect(form.getByRole("textbox", { name: "End time" })).toHaveProperty("value", "02:30");
  const add = form.getByRole<HTMLButtonElement>("button", { name: "Add" });
  expect(add.disabled).toBe(false);
  await act(async () => fireEvent.click(add));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({
        start: { kind: "zoned", value: "20261025T023000", zone: ZURICH },
        end: { kind: "instant", value: "20261025T013000Z" },
      }),
    }),
  );
});

it("preserves an explicitly open Week agenda through opening and saving a draft", async () => {
  const w = world();
  w.port.press = async () => ({ key: "create" });
  const home = "#/cal/week/2026-11-16?panel=agenda";
  const { address } = mountFrame(home, w, NONE);
  expect(document.querySelector(".cal-body-panel")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "New event" }));
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  expect(document.querySelector(".cal-body-panel")).toBeTruthy();
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Trip" } });
  await act(async () => fireEvent.click(form.getByRole("button", { name: "Add" })));
  expect(address.read()).toBe(home);
  expect(document.querySelector(".cal-body-panel")).toBeTruthy();
});

it("keeps the explicitly confirmed next day when the end clock changes", async () => {
  const w = world();
  const press = vi.fn(async () => ({ key: "create" }));
  w.port.press = press;
  mountFrame("#/cal/week/2026-11-19?panel=new&slot=1320-1380", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Night train" } });
  const end = form.getByRole("textbox", { name: "End time" });
  fireEvent.change(end, { target: { value: "01:00" } });
  fireEvent.click(form.getByRole("button", { name: "End date" }));
  const picker = screen.getByRole("dialog", { name: "End date" });
  const selected = dayIn(picker, "2026-11-20");
  expect(document.activeElement).toBe(selected);
  fireEvent.keyDown(selected, { key: "Enter" });
  fireEvent.change(end, { target: { value: "23:00" } });
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  await vi.waitFor(() =>
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_create",
        event: expect.objectContaining({
          start: { kind: "zoned", value: "20261119T220000", zone: ZURICH },
          end: { kind: "zoned", value: "20261120T230000", zone: ZURICH },
        }),
      }),
    ),
  );
});

it("keeps a confirmed inferred date and leaves a stored repeated-hour end untouched", () => {
  const suggested = { ...startDraft("2026-11-19", 0, "1320-1380"), to: "01:00" };
  const picked = pickDraftEnd(suggested, "2026-11-20", ZURICH);
  expect(draftTimes({ ...suggested, ...picked, to: "23:00" }, ZURICH).minutes).toBe(25 * 60);

  const exact = { ...startDraft("2026-10-24", 0, "1350-1590"), laterEnd: true as const };
  expect(pickDraftEnd(exact, "2026-10-25", ZURICH)).toBeNull();
  expect(draftTimes(exact, ZURICH).times?.end).toEqual({ kind: "instant", value: "20261025T013000Z" });
});

it("keeps twenty elapsed minutes when an overnight draft moves into the repeated hour", () => {
  const day = "2026-10-25";
  const draft = startDraft(day, 0, "1420-1440");
  const moved = { ...draft, ...moveDraftStart(draft, day, "02:50", ZURICH) };
  const firstStart = Date.UTC(2026, 9, 25, 0, 50);
  const secondEnd = Date.UTC(2026, 9, 25, 1, 10);
  expect(endDayOf(moved)).toBe(day);
  expect(moved.to).toBe("02:10");
  expect(draftTimes(moved, ZURICH)).toMatchObject({
    times: {
      start: { kind: "zoned", zone: ZURICH, value: "20261025T025000" },
      end: { kind: "instant", value: "20261025T011000Z" },
    },
    minutes: 20,
    instants: { start: firstStart, end: secondEnd },
  });
  const again = { ...moved, ...moveDraftStart(moved, day, "03:15", ZURICH) };
  expect(again.to).toBe("03:35");
  expect(draftTimes(again, ZURICH).minutes).toBe(20);
});

it("restores a midnight end after switching through all day", () => {
  const day = "2026-11-19";
  for (const endDay of [null, "2026-11-20"]) {
    const draft = { ...startDraft(day, 0, "1380-1440"), endDay };
    const allDay = { ...draft, ...toggleDraftAllDay(draft, true) };
    expect(draftTimes(allDay, ZURICH).times).toEqual({
      start: { kind: "date", value: "20261119" },
      end: { kind: "date", value: "20261120" },
    });
    const restored = { ...allDay, ...toggleDraftAllDay(allDay, false) };
    expect(restored).toMatchObject({ from: "23:00", to: "00:00", endDay });
    expect(draftTimes(restored, ZURICH).minutes).toBe(60);
  }

  const allDay = startDraft(day, 13 * 60, "date-2026-11-21");
  const timed = { ...allDay, ...toggleDraftAllDay(allDay, false) };
  expect(timed).toMatchObject({ from: "09:00", to: "10:00", endDay: "2026-11-21" });
});

it("offers the current zone on a fresh timed event and saves both times in the chosen zone", async () => {
  const w = world();
  const pressed: CalendarAct[] = [];
  w.port.press = async (act) => {
    pressed.push(act);
    return { key: "create" };
  };
  mountFrame("#/cal/week/2026-11-16?panel=new&slot=600-660", w, NONE, { timeZone: ZURICH });
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  const zone = form.getByRole("button", { name: "Time zone" });
  expect(zone.textContent).toContain(ZURICH);
  fireEvent.click(zone);
  const picker = within(screen.getByRole("dialog", { name: "Time zone" }));
  fireEvent.change(picker.getByRole("textbox"), { target: { value: "Tokyo" } });
  fireEvent.click(picker.getByRole("menuitemradio", { name: "Asia/Tokyo" }));
  fireEvent.change(form.getByRole("textbox", { name: "New event" }), { target: { value: "Review" } });
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  await vi.waitFor(() =>
    expect(pressed).toMatchObject([
      {
        kind: "calendar_event_create",
        event: { start: { zone: "Asia/Tokyo" }, end: { zone: "Asia/Tokyo" } },
      },
    ]),
  );
});

function sharedCalendars(hiddenWriter = false) {
  const w = mirror(prefs);
  w.put("calendar_connection", "conn-1", connectionRecord());
  w.put("calendar", "personal", calendarRecord({ id: "personal", access: "reader" }));
  w.put("calendar", "stream", calendarRecord({ id: "stream", subscribed: true }));
  w.put(
    "calendar",
    "birch",
    calendarRecord({ id: "birch", name: "Birch", shown: false, access: hiddenWriter ? "writer" : "reader" }),
  );
  return w;
}

it.each(["button", "shortcut", "cell", "menu"])(
  "explains missing write access from the Month %s",
  (entry) => {
    mountFrame("#/cal/month/2026-11-16", sharedCalendars(), NONE);
    const cell = document.querySelector<HTMLElement>('.oh-mo-cell[data-cal-drop-day="2026-11-20"]')!;
    if (entry === "button") fireEvent.click(screen.getByRole("button", { name: "New event" }));
    if (entry === "shortcut") fireEvent.keyDown(document.body, { key: "c" });
    if (entry === "cell") fireEvent.click(cell);
    if (entry === "menu") {
      fireEvent.contextMenu(cell, { clientX: 60, clientY: 80 });
      fireEvent.click(screen.getByRole("menuitem", { name: "New event" }));
    }
    const form = within(screen.getByRole("dialog", { name: "New event" }));
    expect(form.getByText(/You cannot add events to any of your calendars/)).toBeTruthy();
    expect(form.getByRole<HTMLButtonElement>("button", { name: "Add" }).disabled).toBe(true);
  },
);

for (const locale of ["de", "en"] as const) {
  const german = locale === "de";
  const title = german ? "Neuer Termin" : "New event";
  const language = { locale, words: german ? { ...calendarDe, ...dayDe } : {} };
  it(`saves to the hidden writable calendar from the Month menu in ${locale}`, async () => {
    const w = sharedCalendars(true);
    const pressed: CalendarAct[] = [];
    w.port.press = async (act) => {
      pressed.push(act);
      if (act.kind !== "calendar_event_create") throw new Error("Unexpected calendar action");
      w.put("calendar_event", act.eventId, {
        ...act.event,
        id: act.eventId,
        calendarId: act.calendarId,
        uid: act.eventId,
        recurrenceId: "",
        thisAndFuture: false,
        sequence: 0,
        status: "confirmed",
        duration: null,
        startsAt: UPDATED,
        endsAt: UPDATED,
        occurrenceAt: null,
        repeat: null,
        organizer: null,
        myAnswer: null,
        heldBack: false,
        invitees: [],
        alarms: [],
        cut: false,
        writes: [],
        updatedAt: UPDATED,
      } satisfies CalendarEventRecord);
      return { key: "saved" };
    };
    w.port.verdict = () => ({ kind: "taken", write: null });
    const setup = setupPort(async () => [], {
      setCalendar: async (id, change) => {
        w.put("calendar", id, { ...(w.engine.store.get("calendar", id) as object), ...change });
      },
    });
    mountFrame("#/cal/month/2026-11-16", w, setup, language);
    fireEvent.contextMenu(document.querySelector('.oh-mo-cell[data-cal-drop-day="2026-11-20"]')!, {
      clientX: 60,
      clientY: 80,
    });
    expect(screen.getByRole("menuitem", { name: german ? "Zu diesem Tag" : "Go to this day" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: title }));
    const form = within(screen.getByRole("dialog", { name: title }));
    expect(form.getByText("Birch")).toBeTruthy();
    fireEvent.change(form.getByRole("textbox", { name: title }), { target: { value: "Kayaking" } });
    await act(async () => fireEvent.click(form.getByRole("button", { name: german ? "Hinzufügen" : "Add" })));
    expect(pressed).toMatchObject([
      { kind: "calendar_event_create", calendarId: "birch", event: { title: "Kayaking" } },
    ]);
    expect(w.engine.store.get("calendar", "birch")).toMatchObject({ shown: true });
    expect(screen.queryByRole("dialog", { name: title })).toBeNull();
    expect(await screen.findByRole("button", { name: /Kayaking/ })).toBeTruthy();
    const report = document.querySelector(".oh-report");
    expect(report?.textContent).toBe(german ? "Birch wird jetzt angezeigt" : "Birch is now shown");
    expect(report?.querySelector(".oh-dot")).not.toBeNull();
  });

  it(`links the read-only editor to calendar accounts in ${locale}`, () => {
    const { address } = mountFrame("#/cal/week/2026-11-16?panel=new", sharedCalendars(), NONE, language);
    const form = within(screen.getByRole("dialog", { name: title }));
    expect(
      form.getByText(
        german
          ? /Bitte die Person, die diesen Kalender geteilt hat/
          : /Ask the person who shared this calendar/,
      ),
    ).toBeTruthy();
    fireEvent.click(form.getByRole("link", { name: german ? /Kalender-Accounts/ : /Calendar accounts/ }));
    expect(address.read()).toBe("#/cal/calendars/calaccounts");
  });
}

it("explains the first calendar sync until calendars arrive", () => {
  const w = mirror(prefs);
  w.put("calendar_connection", "conn-1", connectionRecord({ lastSyncedAt: null }));
  mountFrame("#/cal/week/2026-11-16", w, NONE);
  fireEvent.click(screen.getByRole("button", { name: "New event" }));
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  expect(form.queryByText(/You cannot add events/)).toBeNull();
  expect(form.getByText("Your calendars are still loading.")).toBeTruthy();
  act(() => w.put("calendar", "cal-1", calendarRecord()));
  expect(form.getByText("Studio")).toBeTruthy();
  expect(form.queryByText("Your calendars are still loading.")).toBeNull();
});

it("keeps a restored title and replaces a saved view-only destination", async () => {
  window.localStorage.setItem(
    "ohmail.ui.calendar.newEventDraft.acct-1",
    JSON.stringify({ calendar: "limited", draft: { ...startDraft("2026-11-16", 540), title: "Kayaking" } }),
  );
  mountFrame("#/cal/week/2026-11-16?panel=new", world(), NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  expect(form.getByDisplayValue("Kayaking")).toBeTruthy();
  expect(await form.findByText("Personal")).toBeTruthy();
  expect(form.getByRole<HTMLButtonElement>("button", { name: "Add" }).disabled).toBe(false);
});

function holdOn(place: "month" | "week") {
  vi.useRealTimers();
  vi.useFakeTimers({ now: new Date(2026, 10, 16, 9) });
  mountFrame(`#/cal/${place}/2026-11-16`, world(), NONE, { window: fakeWindow("phone") });
  // The day's column or cell: the all-day row above the hours takes a paste of its own, also while it is empty.
  const cell = document.querySelector<HTMLElement>(
    '[data-cal-drop-day="2026-11-16"]:not([data-cal-drop-kind="all-day"])',
  )!;
  const weeks = cell.closest<HTMLElement>(".oh-mo-weeks");
  if (weeks) weeks.scrollTo = vi.fn();
  vi.spyOn(cell, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 1440));
  const touch = (type: string, clientY = 600) =>
    fireEvent(
      cell,
      Object.assign(new MouseEvent(type, { bubbles: true, button: 0, clientX: 20, clientY }), {
        pointerType: "touch",
        pointerId: 1,
        isPrimary: true,
      }),
    );
  touch("pointerdown");
  act(() => vi.advanceTimersByTime(500));
  expect(cell.closest(".cal-body-view")?.hasAttribute("data-cal-range-held")).toBe(true);
  return touch;
}

it("opens the phone's day menu after a stationary hold in the Month", () => {
  holdOn("month")("pointerup");
  expect(screen.getByRole("menuitem", { name: "Go to this day" })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "New event" }));
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  expect(form.getByRole("button", { name: "Event date" }).textContent).toBe("Mon 16 Nov");
  expect(form.getByRole("switch", { name: "All day" }).getAttribute("aria-checked")).toBe("true");
});

it.each([0, 1, 8])("makes an hour where the finger rests, though it rolls %s px", (roll) => {
  const touch = holdOn("week");
  if (roll) touch("pointermove", 600 + roll);
  touch("pointerup", 600 + roll);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  expect(form.getByRole("button", { name: "Event date" }).textContent).toBe("Mon 16 Nov");
  expect(form.getByDisplayValue("10:00")).toBeTruthy();
  expect(form.getByDisplayValue("11:00")).toBeTruthy();
});

it("sets up a birthday in any order: the repeat follows the day, the little month begins as the calendar does", async () => {
  const w = world();
  w.put("calendar_connection", "conn-1", connectionRecord({ repeatShapes: ["yearly_by_date/never"] }));
  mountFrame("#/cal/day/2026-11-16?panel=new", w, NONE);
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  await form.findByText("Personal");
  const words = form.getAllByRole("button").map((button) => button.textContent);
  expect(words.filter((word) => ["Repeat", "Place", "Alert", "Notes"].includes(word ?? ""))).toEqual([
    "Repeat",
    "Place",
    "Alert",
    "Notes",
  ]);
  fireEvent.click(form.getByRole("button", { name: "Repeat" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Every year on 16 November" }));
  fireEvent.click(form.getByRole("button", { name: "Event date" }));
  const month = within(screen.getByRole("dialog", { name: "Event date" }));
  const first = month.getAllByRole("gridcell")[0]!;
  expect(within(first).getByRole("button", { name: /^Monday / })).toBeTruthy();
  fireEvent.click(month.getByRole("button", { name: "Friday 20 November" }));
  expect(form.getByRole("button", { name: "Repeat" }).textContent).toBe("Every year on 20 November");
  fireEvent.click(form.getByRole("button", { name: "Alert" }));
  expect(screen.getByRole("menu", { name: "Alert" })).toBeTruthy();
});
