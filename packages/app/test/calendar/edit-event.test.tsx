/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { dayIn, pickDay } from "./pick-day.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { MailStateContext, type MailStateBinding } from "@ohmail/app-logic/mail-state";
import {
  boundariesOf,
  dayShort,
  eventTimeOf,
  readerZones,
  type CalendarEventRecord,
  type CalendarPort,
} from "@ohmail/app-logic/calendar";
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };
import eventDe from "../../messages/event.de.json" with { type: "json" };
import eventEn from "../../messages/event.en.json" with { type: "json" };
import readerInvitationEn from "../../messages/reader-invitation.en.json" with { type: "json" };
import dayEn from "../../messages/day.en.json" with { type: "json" };
import calmail from "../../messages/calmail.en.json" with { type: "json" };
import invitationsDe from "../../messages/invitations.de.json" with { type: "json" };
import invitationsEn from "../../messages/invitations.en.json" with { type: "json" };
import { calendar } from "../../src/calendar/entry.js";
import { clearNewEventDraft } from "../../src/calendar/new-event-draft.js";
import { CALENDAR_DEVICE_START, CalendarDeviceContext } from "../../src/calsettings/index.js";
import { gardenGuests, guestOrganizer } from "./guest-fixture.js";
import { InvitationLetterCard } from "../../src/reader/InvitationLetterCard.js";
import { fakeMail, mountReader, WORDS as readerWords } from "../reader/support/mail.js";
import type { CalendarTime, EngineMessage, MessageDTO } from "@ohmail/wire";
import { letter } from "../reader/support/fake-mail.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";
import { draftOfRecord, eventChanges, patchOnScope } from "../../src/calendar/edit-draft.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { DayAnswer } from "@ohmail/client-engine/calendar-acts";
import type { EditableEvent } from "../../src/calendar/editable-event.js";
import { reviewedEventAct } from "../../src/calendar/event-action-act.js";
import { changedTimes } from "../../src/calendar/event-time-change.js";
import {
  calendarRecord,
  connectionRecord,
  mirror,
  mountFrame,
  setupPort,
  NONE,
  UPDATED,
  ZURICH,
  WORDS as calendarWords,
} from "../calsetup/world.js";

const dayGrid = () => within(screen.getByRole("region", { name: dayEn.day.hours }));

const mailState = { state: { settled: true, owed: false } } as MailStateBinding;

function WithMailState({ children }: { children: ReactNode }) {
  return <MailStateContext.Provider value={mailState}>{children}</MailStateContext.Provider>;
}

const utc = (value: string): CalendarTime => ({ kind: "instant", value });

function meeting(over: Partial<CalendarEventRecord> = {}): CalendarEventRecord {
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
    ...(over.repeat && {
      deleteScopes: ["record", "occurrence", "following"] as const,
      deleteMembers: [{ at: null, range: false, organizer: null, guests: [] }],
    }),
    ...over,
  };
}
function eventWorld(record: CalendarEventRecord) {
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord());
  world.put("calendar", "cal-1", calendarRecord());
  world.put("calendar_event", record.id, record);
  return world;
}
function open(record: CalendarEventRecord) {
  const world = eventWorld(record);
  const mounted = mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: calmail });
  return { world, ...mounted };
}
it.each([
  ["en", "overlaps Crossing", "overlaps Later"],
  ["de", "überschneidet sich mit Crossing", "überschneidet sich mit Later"],
] as const)(
  "shows a calendar square for an overlap in %s and skips adjacent events",
  (locale, crossing, later) => {
    const world = eventWorld(meeting());
    world.put("calendar_event", "crossing", meeting({ id: "crossing", uid: "crossing", title: "Crossing" }));
    world.put(
      "calendar_event",
      "later",
      meeting({
        id: "later",
        uid: "later",
        title: "Later",
        start: { kind: "zoned", value: "20261116T100000", zone: ZURICH },
        end: { kind: "zoned", value: "20261116T110000", zone: ZURICH },
      }),
    );
    mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, {
      locale,
      words: locale === "de" ? calendarDe : undefined,
    });
    const card = within(screen.getByRole("dialog", { name: "Kiln check" }));
    expect(card.getByText(crossing).firstElementChild).toBeTruthy();
    expect(card.queryByText(later)).toBeNull();
  },
);

it.each(["en", "de"] as const)("explains a rejected change of hours on the %s event card", (locale) => {
  const world = eventWorld(meeting());
  const events = world.port.events();
  world.port.events = () =>
    events.map((event) => ({ ...event, refusal: "field_unwritable", refusedWriteId: "hours" }));
  const words = locale === "de" ? eventDe : eventEn;
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, {
    locale,
    words: { ...(locale === "de" ? invitationsDe : invitationsEn), ...words },
  });
  const card = within(screen.getByRole("dialog", { name: "Kiln check" }));
  expect(card.getByText(words.event.fault.notKept.replace(/\.$/, ""), { exact: false })).toBeTruthy();
});

it.each(["version_stale", "expired", "read_only"] as const)(
  "uses the read layout for a %s write",
  async (refusal) => {
    const world = eventWorld(meeting());
    const events = world.port.events();
    world.port.events = () => events.map((event) => ({ ...event, refusal, refusedWriteId: "failed-write" }));
    const press = vi.fn(async () => ({ key: "retry" }));
    world.port.press = press;
    mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: invitationsEn });
    const card = within(screen.getByRole("dialog", { name: "Kiln check" }));
    if (refusal === "version_stale") {
      expect(card.getByText("changed elsewhere").hasAttribute("data-hot")).toBe(true);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    } else {
      expect(card.getByText("Not saved")).toBeTruthy();
      const toolbar = within(screen.getByRole("toolbar", { name: "Event actions" }));
      const primary = toolbar.getByRole("button", { name: "Try again" });
      expect(toolbar.getAllByRole("button")[0]).toBe(primary);
      expect(toolbar.getByRole("button", { name: "Edit" })).toBeTruthy();
      fireEvent.click(primary);
      expect(press.mock.calls).toEqual([[{ kind: "calendar_write_retry", writeId: "failed-write" }]]);
      await act(async () => {});
    }
  },
);

it.each(["google", "microsoft", "caldav"] as const)(
  "keeps the remote %s version visible and opens a fresh editor after a refused local edit",
  async (provider) => {
    const remote = meeting({ title: "Remote edit" });
    const world = eventWorld(remote);
    world.put("calendar_connection", "conn-1", connectionRecord({ provider }));
    const events = world.port.events();
    world.port.events = () =>
      events.map((event) => ({ ...event, refusal: "version_stale", refusedWriteId: "offline-edit" }));
    const press = vi.fn(async () => ({ key: "fresh-edit" }));
    world.port.press = press;
    mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: invitationsEn });
    const card = within(await screen.findByRole("dialog", { name: remote.title }));
    expect(card.getByText("changed elsewhere")).toBeTruthy();
    expect(card.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(card.getByRole("button", { name: "Edit" }));
    const edit = within(await screen.findByRole("dialog", { name: "Edit event" }));
    expect(edit.getByDisplayValue("Remote edit")).toBeTruthy();
    expect(press).not.toHaveBeenCalled();
  },
);

it("discards the refused write from its event without removing the event", async () => {
  const world = eventWorld(meeting());
  const events = world.port.events();
  world.port.events = () =>
    events.map((event) => ({ ...event, refusal: "read_only", refusedWriteId: "failed-write" }));
  const press = vi.fn(async () => ({ key: "discard" }));
  world.port.press = press;
  mountReader({
    letters: [],
    open: null,
    size: "phone",
    host: {
      engine: Object.assign(fakeMail([]).engine, { store: world.engine.store }),
      calendar,
      products: "both",
      wires: { calendar: world.port },
      address: fakeAddress("#/cal/week/2026-11-16/e/firing"),
    },
    words: { ...calendarWords.en, ...invitationsEn },
    wrapper: WithMailState,
  });
  const card = within(screen.getByRole("dialog", { name: "Kiln check" }));
  expect(card.getByText("Not saved")).toBeTruthy();
  expect(card.getByRole("button", { name: "Try again" })).toBeTruthy();
  const discard = card.getByRole("button", { name: "Discard changes" });
  fireEvent.click(discard);
  expect(press.mock.calls).toEqual([[{ kind: "calendar_write_dismiss", writeId: "failed-write" }]]);
  await act(async () => {});
});

it("reopens a refused CalDAV create from its unsaved event after reload", async () => {
  const address = ["mara", "example.test"].join("@");
  const invitee = { address, name: "Mara", role: "required" as const };
  const record = meeting({ uid: "pending:write", invitees: [{ ...invitee, answer: "none" }] });
  record.writes = [
    {
      id: "write",
      key: "create",
      state: "refused",
      part: null,
      reason: "invitees_unsupported",
      at: UPDATED,
      act: {
        kind: "calendar_event_create",
        eventId: record.id,
        calendarId: record.calendarId,
        event: { ...record, end: record.end!, repeat: null, invitees: [invitee], alarms: [] },
      },
    },
  ];
  const world = eventWorld(record);
  const events = world.port.events();
  world.port.events = () =>
    events.map((event) => ({
      ...event,
      refusal: "invitees_unsupported",
      refusedWriteId: "write",
    }));
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: invitationsEn });
  const card = within(screen.getByRole("dialog", { name: "Kiln check" }));
  expect(card.getByText("Not saved")).toBeTruthy();
  expect(card.getByText("This calendar cannot send invitations.")).toBeTruthy();
  expect(card.queryByRole("button", { name: "Try again" })).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "Reopen draft" }));
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  expect(form.getByRole("textbox", { name: "New event" })).toHaveProperty("value", record.title);
  expect(form.getByRole("button", { name: "Save without invitees" })).toBeTruthy();
});

it("offers Duplicate and moves Hide this calendar under More for a read-only event", async () => {
  const world = eventWorld(meeting());
  world.put("calendar", "cal-1", calendarRecord({ access: "reader" }));
  world.put("calendar", "personal", calendarRecord({ id: "personal", name: "Personal" }));
  const setup = setupPort(async () => []);
  mountFrame("#/cal/week/2026-11-16/e/firing", world, setup);
  expect(screen.getByRole("button", { name: "Duplicate" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  const toolbar = within(screen.getByRole("toolbar", { name: "Event actions" }));
  fireEvent.click(toolbar.getByRole("button", { name: "More" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Hide this calendar" }));
  expect(setup.setCalendar).toHaveBeenCalledWith("cal-1", { shown: false });
  await act(async () => {});
  const press = vi.fn(async () => ({ key: "create" }));
  world.port.press = press;
  fireEvent.click(toolbar.getByRole("button", { name: "Duplicate" }));
  const draft = within(screen.getByRole("dialog", { name: "New event" }));
  expect((draft.getByRole("textbox", { name: "New event" }) as HTMLInputElement).value).toBe("Kiln check");
  expect(draft.getByRole("button", { name: "Calendar" }).textContent).toContain("Personal");
  expect(press).not.toHaveBeenCalled();
});

it("opens the selected event from the Day context menu without writing", () => {
  const world = eventWorld(meeting());
  const press = vi.fn();
  world.port.press = press;
  mountFrame("#/cal/day/2026-11-16", world, NONE);
  const event = dayGrid().getByRole("button", { name: /^Kiln check/ });
  fireEvent.contextMenu(event, { clientX: 200, clientY: 180 });
  const menu = within(screen.getByRole("menu", { name: "Event actions" }));
  fireEvent.click(menu.getByRole("menuitem", { name: "Open event" }));
  expect(screen.getByRole("dialog", { name: "Kiln check" })).toBeTruthy();
  expect(press).not.toHaveBeenCalled();
});

it("opens calendar row actions by pointer and keyboard and applies them only to that calendar", async () => {
  const world = eventWorld(meeting());
  world.put("calendar", "cal-1", calendarRecord({ name: "Workshop" }));
  world.put("calendar", "neighbour", calendarRecord({ id: "neighbour", name: "Neighbour" }));
  const setup = setupPort(async () => []);
  mountFrame("#/cal/day/2026-11-16", world, setup);
  fireEvent.click(screen.getByRole("button", { name: "Calendars", exact: true }));
  const row = screen.getByRole("button", { name: "Workshop", exact: true });
  fireEvent.contextMenu(row, { clientX: 110, clientY: 320 });
  fireEvent.click(screen.getByRole("menuitem", { name: "Check now" }));
  expect(setup.check).toHaveBeenCalledWith("conn-1", "cal-1");
  row.focus();
  fireEvent.keyDown(row, { shiftKey: true, key: "F10" });
  fireEvent.click(screen.getByRole("menuitem", { name: "Colour" }));
  const palette = screen.getByRole("menu", { name: "Colour" });
  fireEvent.click(within(palette).getByRole("menuitemradio", { name: "Violet" }));
  expect(setup.setCalendar).toHaveBeenCalledWith("cal-1", { color: expect.stringMatching(/^#[0-9a-f]{6}$/) });
  fireEvent.keyDown(row, { key: "ContextMenu" });
  fireEvent.click(screen.getByRole("menuitem", { name: "Show only this calendar" }));
  expect(setup.setCalendar).toHaveBeenCalledWith("neighbour", { shown: false });
  await act(async () => {});
});

it.each(["month", "agenda"])("opens the focused %s event menu and restores the opener", (view) => {
  const world = eventWorld(meeting());
  mountFrame(`#/cal/${view}/2026-11-16`, world, NONE);
  const opener = screen.getByRole("button", { name: /Kiln check/ });
  opener.focus();
  fireEvent.keyDown(opener, { key: "ContextMenu" });
  const first = screen.getByRole("menuitem", { name: "Open event" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "Escape" });
  expect(document.activeElement).toBe(opener);
  expect(screen.queryByRole("menu", { name: "Event actions" })).toBeNull();
});

it("opens a side Agenda event outside the Day window and clears its menu on navigation", () => {
  const world = eventWorld(meeting());
  const next = meeting({
    id: "future",
    uid: "future",
    title: "Next workshop",
    start: { kind: "instant", value: "20261121T100000Z" },
    end: { kind: "instant", value: "20261121T110000Z" },
  });
  world.put("calendar_event", next.id, next);
  const { address } = mountFrame("#/cal/day/2026-11-16?panel=agenda", world, NONE);
  const row = screen.getByRole("button", { name: /Next workshop/ });
  fireEvent.contextMenu(row);
  fireEvent.click(screen.getByRole("menuitem", { name: "Open event" }));
  expect(address.read()).toContain("future");
  expect(screen.getByRole("dialog", { name: next.title })).toBeTruthy();
  expect(screen.queryByRole("menu", { name: "Event actions" })).toBeNull();
});

it.each(["owner", "reader"] as const)("honors focused Day chip Delete on %s access", (access) => {
  const world = eventWorld(meeting());
  world.put("calendar", "cal-1", calendarRecord({ access }));
  const hold = vi.fn(async () => ({
    key: "held",
    deadline: 1000,
    remainingMs: () => 1000,
    undo: async () => true,
  }));
  world.port.holdDelete = hold;
  mountFrame("#/cal/day/2026-11-16", world, NONE);
  const chip = dayGrid().getByRole("button", { name: /^Kiln check/ });
  chip.focus();
  fireEvent.keyDown(chip, { key: "Delete" });
  expect(hold).toHaveBeenCalledTimes(access === "owner" ? 1 : 0);
});

it("offers the focused Day event's editor and verified call link, then drops the stale menu on navigation", () => {
  const link = "https://meet.google.com/abc-defg-hij";
  const world = eventWorld(meeting({ callLink: link }));
  const { address } = mountFrame("#/cal/day/2026-11-16", world, NONE);
  const chip = dayGrid().getByRole("button", { name: /^Kiln check/ });
  fireEvent.contextMenu(chip);
  const menu = within(screen.getByRole("menu", { name: "Event actions" }));
  expect(menu.getByRole("menuitem", { name: "Edit" })).toBeTruthy();
  expect(menu.getByRole("menuitem", { name: /Join/ }).getAttribute("href")).toBe(link);
  act(() => address.visit("#/cal/day/2026-11-17"));
  expect(screen.queryByRole("menu", { name: "Event actions" })).toBeNull();
});

it("clears an open calendar menu when the engine changes on the same route", () => {
  const world = eventWorld(meeting());
  const other = eventWorld(meeting({ title: "Another account's event" }));
  const mounted = mountReader({
    letters: [],
    open: null,
    host: {
      engine: Object.assign(fakeMail([]).engine, { store: world.engine.store }),
      products: "both",
      calendar,
      wires: { calendar: world.port },
      address: fakeAddress("#/cal/day/2026-11-16"),
    },
    words: calendarWords.en,
    wrapper: WithMailState,
  });
  fireEvent.contextMenu(dayGrid().getByRole("button", { name: /^Kiln check/ }));
  expect(screen.getByRole("menu", { name: "Event actions" })).toBeTruthy();
  act(() => mounted.replaceEngine(Object.assign(fakeMail([]).engine, { store: other.engine.store })));
  expect(screen.queryByRole("menu", { name: "Event actions" })).toBeNull();
});

it("offers navigation and explains write access from a read-only Week slot", () => {
  const world = eventWorld(meeting());
  world.put("calendar", "cal-1", calendarRecord({ access: "reader" }));
  mountFrame("#/cal/week/2026-11-16", world, NONE);
  const tuesday = screen.getByRole("group", { name: /Tuesday,? 17 November/ });
  vi.spyOn(tuesday, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 90, 1440));
  fireEvent.contextMenu(tuesday, { clientX: 45, clientY: 687 });
  expect(screen.getByRole("menuitem", { name: "Go to this day" })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "New event" }));
  expect(screen.getByText(/You cannot add events to any of your calendars/)).toBeTruthy();
});

it("opens the Day menu for an all-day event", () => {
  const world = eventWorld(
    meeting({
      start: { kind: "date", value: "20261116" },
      end: { kind: "date", value: "20261117" },
    }),
  );
  mountFrame("#/cal/day/2026-11-16", world, NONE);
  fireEvent.contextMenu(dayGrid().getByRole("button", { name: /^Kiln check/ }));
  expect(screen.getByRole("menuitem", { name: "Open event" })).toBeTruthy();
});

it("opens the event selected from the Week context menu", () => {
  const world = eventWorld(meeting());
  mountFrame("#/cal/week/2026-11-16", world, NONE);
  const event = screen.getByRole("button", { name: /^Kiln check/ });
  fireEvent.contextMenu(event, { clientX: 200, clientY: 180 });
  const menu = within(screen.getByRole("menu", { name: "Event actions" }));
  fireEvent.click(menu.getByRole("menuitem", { name: "Open event" }));
  expect(screen.getByRole("dialog", { name: "Kiln check" })).toBeTruthy();
});

it("opens the Week event menu from the keyboard and returns focus to the event on Escape", () => {
  const world = eventWorld(meeting());
  mountFrame("#/cal/week/2026-11-16", world, NONE);
  const event = screen.getByRole("button", { name: /^Kiln check/ });
  event.focus();
  fireEvent.keyDown(event, { key: "F10", shiftKey: true });
  const menu = within(screen.getByRole("menu", { name: "Event actions" }));
  const first = menu.getByRole("menuitem", { name: "Open event" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "Escape" });
  expect(screen.queryByRole("menu", { name: "Event actions" })).toBeNull();
  expect(document.activeElement).toBe(event);
});

it("opens the same editor directly from the Week event context menu", () => {
  const world = eventWorld(meeting());
  mountFrame("#/cal/week/2026-11-16", world, NONE);
  fireEvent.contextMenu(screen.getByRole("button", { name: /^Kiln check/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
  const editor = within(screen.getByRole("dialog", { name: "Edit event" }));
  expect(editor.getByRole("textbox", { name: "Event title" })).toHaveProperty("value", "Kiln check");
});

it("duplicates the event from its Week context menu without saving the copy", () => {
  const world = eventWorld(meeting());
  const press = vi.fn();
  world.port.press = press;
  mountFrame("#/cal/week/2026-11-16", world, NONE);
  fireEvent.contextMenu(screen.getByRole("button", { name: /^Kiln check/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
  const draft = within(screen.getByRole("dialog", { name: "New event" }));
  expect(draft.getByRole("textbox", { name: "New event" })).toHaveProperty("value", "Kiln check");
  expect(press).not.toHaveBeenCalled();
});

it("uses the selected grid half hour for a new event", () => {
  const world = eventWorld(meeting());
  mountFrame("#/cal/week/2026-11-16", world, NONE);
  const tuesday = screen.getByRole("group", { name: /Tuesday,? 17 November/ });
  vi.spyOn(tuesday, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 90, 1440));
  fireEvent.contextMenu(tuesday, { clientX: 45, clientY: 687 });
  fireEvent.click(screen.getByRole("menuitem", { name: "New event" }));
  const editor = within(screen.getByRole("dialog", { name: "New event" }));
  expect(editor.getByLabelText("Start time")).toHaveProperty("value", "09:30");
  expect(editor.getByLabelText("End time")).toHaveProperty("value", "10:30");
});

it("goes to the day selected from the Week grid context menu", () => {
  const world = eventWorld(meeting());
  const { address } = mountFrame("#/cal/week/2026-11-16", world, NONE);
  const friday = screen.getByRole("group", { name: /Friday,? 20 November/ });
  vi.spyOn(friday, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 90, 1440));
  fireEvent.contextMenu(friday, { clientX: 45, clientY: 687 });
  fireEvent.click(screen.getByRole("menuitem", { name: "Go to this day" }));
  expect(address.read()).toBe("#/cal/day/2026-11-20");
});

function openWithMailboxes(
  record: CalendarEventRecord,
  mailboxes: () => Promise<unknown[]>,
  route = "#/cal/week/2026-11-16/e/firing",
  letters: readonly EngineMessage[] = [],
) {
  const world = eventWorld(record);
  mountReader({
    letters,
    open: null,
    host: {
      engine: Object.assign(fakeMail([]).engine, { store: world.engine.store }),
      calendar,
      products: "both",
      wires: { calendar: world.port },
      mailboxes,
      address: fakeAddress(route),
    },
    words: { ...readerWords.en, ...calendarWords.en, ...calmail, ...invitationsEn },
    wrapper: WithMailState,
  });
  return world;
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-16T08:00:00Z"));
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  clearNewEventDraft("acct-1");
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("saves only the fields changed in a personal event and returns to its card", async () => {
  const record = meeting();
  const { world } = open(record);
  const press = vi.fn(async () => ({ key: "change" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const edit = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(edit.getByRole("textbox", { name: "Event title" }), { target: { value: "Glaze check" } });
  expect(press).not.toHaveBeenCalled();
  fireEvent.click(edit.getByRole("button", { name: "Save" }));
  await act(async () => {});
  expect(press.mock.calls).toEqual([
    [
      {
        kind: "calendar_event_update",
        scope: { kind: "record" },
        base: record.updatedAt,
        eventId: record.id,
        change: { title: "Glaze check" },
        audience: { organizer: null, guests: [] },
      },
    ],
  ]);
  expect(screen.queryByRole("dialog", { name: "Edit event" })).toBeNull();
  expect(screen.getByRole("dialog", { name: record.title })).toBeTruthy();
});

it("takes the focus into the editor on a touch screen without raising the keyboard, and closes it by Escape", async () => {
  mountFrame("#/cal/week/2026-11-16/e/firing", eventWorld(meeting()), NONE, {
    words: calmail,
    window: fakeWindow("phone"),
  });
  expect(document.documentElement.dataset.touch).toBe("1");
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const edit = screen.getByRole("dialog", { name: "Edit event" });
  const focused = document.activeElement as HTMLElement;
  expect(edit.contains(focused)).toBe(true);
  expect(focused).not.toBe(within(edit).getByRole("textbox", { name: "Event title" }));
  expect(screen.queryByRole("button", { name: "Close event editor" })).toBeNull();
  expect(within(edit).getByRole("button", { name: "Cancel" })).toBeTruthy();
  fireEvent.keyDown(focused, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Edit event" })).toBeNull();
  expect(screen.getByRole("dialog", { name: "Kiln check" })).toBeTruthy();
});

it("the event date opens the current calendar picker and accepts a day with the keyboard", async () => {
  open(meeting());
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const edit = within(screen.getByRole("dialog", { name: "Edit event" }));
  const date = edit.getByRole("button", { name: "Event date" });
  fireEvent.click(date);
  const grid = within(screen.getByRole("dialog", { name: "Event date" })).getByRole("grid");
  /* The month every other day is chosen in: its days are the ones the small month draws. */
  expect(grid.closest(".oh-mini")).not.toBeNull();
  const day = (name: string) => within(grid).getByRole("button", { name });
  const current = day("Monday 16 November");
  const next = day("Tuesday 17 November");
  expect(document.activeElement).toBe(current);
  fireEvent.keyDown(current, { key: "ArrowRight" });
  expect(document.activeElement).toBe(next);
  fireEvent.keyDown(next, { key: "Enter" });
  expect(screen.queryByRole("dialog", { name: "Event date" })).toBeNull();
  expect(date.textContent).toBe(dayShort("2026-11-17", "en", "2026"));
  expect(document.activeElement).toBe(date);
});

it("withdraws the editor and its unsent words when the calendar becomes busy-only", async () => {
  const { world } = open(meeting());
  const press = vi.fn(async () => ({ key: "change" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Event title" }), {
    target: { value: "New private words" },
  });
  act(() => world.put("calendar", "cal-1", calendarRecord({ access: "busy" })));
  expect(screen.getByRole("dialog", { name: "Busy" })).toBeTruthy();
  expect(screen.queryByDisplayValue("New private words")).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(press).not.toHaveBeenCalled();
});
it("preserves an existing long event and its provider fields when only the place changes", () => {
  const r = meeting({
    end: { kind: "zoned", value: "20261120T120000", zone: ZURICH },
    notes: "Provider note",
    private: true,
  });
  const initial = draftOfRecord(r);
  expect(initial.timeEditable).toBe(true);
  expect(eventChanges(r, { ...initial.draft, place: "Studio" }, calendarRecord(), ZURICH)).toEqual({
    place: "Studio",
  });
});
it("writes a booked room back as a room when the guest list changes, and leaves out who was there for information alone", () => {
  const room = {
    name: "Kiln room",
    address: ["kiln-room", "rooms.example.invalid"].join("@"),
    role: "info",
    answer: "accepted",
    resource: true,
  } as const;
  const listener = {
    name: "Lee",
    address: ["lee", "example.invalid"].join("@"),
    role: "info",
    answer: "none",
  } as const;
  const r = meeting({ organizer, invitees: [guest, room, listener] });
  const initial = draftOfRecord(r, ZURICH);
  const added = {
    name: null,
    address: ["new", "example.invalid"].join("@"),
    role: "required",
    answer: "none",
  } as const;
  expect(
    eventChanges(
      r,
      { ...initial.draft, invitees: [...initial.draft.invitees!, added] },
      calendarRecord(),
      ZURICH,
    ),
  ).toEqual({
    invitees: [
      { address: guest.address, name: guest.name, role: "required" },
      { address: room.address, name: room.name, role: "required", resource: true },
      { address: added.address, name: null, role: "required" },
    ],
  });
});

it("keeps the clock type and exclusive end when rescheduling a simple event", () => {
  const r = meeting({
    start: { kind: "instant", value: "20261116T220000Z" },
    end: { kind: "instant", value: "20261116T230000Z" },
  });
  const initial = draftOfRecord(r);
  expect(initial.timeEditable).toBe(true);
  expect(eventChanges(r, { ...initial.draft, to: "01:30" }, calendarRecord(), ZURICH)).toEqual({
    start: r.start,
    end: { kind: "instant", value: "20261117T013000Z" },
  });
  expect(eventChanges(r, { ...initial.draft, allDay: true }, calendarRecord(), ZURICH)).toEqual({
    start: { kind: "date", value: "20261116" },
    end: { kind: "date", value: "20261117" },
  });
});

const organizer = { name: "Clay Studio", address: "studio@example.invalid" };
const guest = {
  name: "Morgan Glass",
  address: "morgan@example.invalid",
  role: "required",
  answer: "accepted",
} as const;

function mailbox(address: string) {
  return { id: address, address, addressIsOwn: true, status: "connected" };
}

it.each(["google", "microsoft", "caldav"] as const)(
  "offers Edit for a meeting the account organized and attends on %s",
  async (provider) => {
    const me = { ...guest, ...organizer };
    const record = meeting({ organizer, invitees: [me, guest], myAnswer: "accepted" });
    const world = openWithMailboxes(record, async () => [mailbox(organizer.address)]);
    act(() => world.put("calendar_connection", "conn-1", connectionRecord({ provider })));
    const card = within(await screen.findByRole("dialog", { name: record.title }));
    fireEvent.click(await card.findByRole("button", { name: "Edit" }));
    expect(screen.getByRole("dialog", { name: "Edit event" })).toBeTruthy();
  },
);

it.each(["google", "microsoft", "caldav"] as const)(
  "offers RSVP on a %s invitation only when the organizer is outside the account",
  async (provider) => {
    const alias = { name: "Studio alias", address: ["alias", "example.invalid"].join("@") };
    const record = meeting({ organizer, invitees: [guest], myAnswer: "none" });
    const world = openWithMailboxes(record, async () => [mailbox(guest.address), mailbox(alias.address)]);
    act(() => world.put("calendar_connection", "conn-1", connectionRecord({ provider })));
    const card = within(await screen.findByRole("dialog", { name: record.title }));
    const actions = /^(Yes|Maybe|No)$/;
    expect(await card.findAllByRole("button", { name: actions })).toHaveLength(3);

    for (const own of [guest, alias]) {
      act(() => world.put("calendar_event", record.id, { ...record, organizer: own }));
      await waitFor(() => expect(card.queryAllByRole("button", { name: actions })).toEqual([]));
      expect(card.getByRole("button", { name: "Edit" })).toBeTruthy();
    }
  },
);

it("shows an iCloud cancellation on the invitee copy and removes the RSVP controls", async () => {
  const record = meeting({ organizer, invitees: [guest], myAnswer: "none" });
  const world = openWithMailboxes(record, async () => [mailbox(guest.address)]);
  act(() =>
    world.put(
      "calendar_connection",
      "conn-1",
      connectionRecord({ provider: "caldav", serverHost: "caldav.icloud.com" }),
    ),
  );
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  expect(await card.findByRole("button", { name: "Yes" })).toBeTruthy();
  act(() => world.put("calendar_event", record.id, { ...record, status: "cancelled", sequence: 2 }));
  expect(card.getByText("cancelled")).toBeTruthy();
  expect(card.queryAllByRole("button", { name: /^(Yes|Maybe|No)$/ })).toEqual([]);
});

it.each([
  ["Europe/Zurich", /^Graph workshop, 11:00 to 12:00/, /^Named workshop, 10:00 to 11:00/],
  ["America/New_York", /^Graph workshop, 05:00 to 06:00/, /^Named workshop, 04:00 to 05:00/],
] as const)(
  "shows the same Graph fallback instant in %s alongside a named-zone event",
  (timeZone, fallback, named) => {
    const record = meeting({
      title: "Graph workshop",
      start: { kind: "instant", value: "20261116T100000Z" },
      end: { kind: "instant", value: "20261116T110000Z" },
    });
    const world = eventWorld(record);
    world.put("calendar_connection", "conn-1", connectionRecord({ provider: "microsoft" }));
    const control = meeting({
      id: "named-workshop",
      uid: "named-workshop",
      title: "Named workshop",
      start: { kind: "zoned", value: "20261116T100000", zone: ZURICH },
      end: { kind: "zoned", value: "20261116T110000", zone: ZURICH },
    });
    world.put("calendar_event", control.id, control);
    mountFrame("#/cal/week/2026-11-16", world, NONE, { timeZone });
    expect(screen.getByRole("button", { name: fallback })).toBeTruthy();
    expect(screen.getByRole("button", { name: named })).toBeTruthy();
  },
);

it.each(["google", "microsoft"] as const)(
  "on a %s calendar shared to write, offers Edit for the organizer copy",
  async (provider) => {
    const me = { ...guest, name: "Me", address: "me@example.invalid" };
    const attending = meeting({ organizer, invitees: [me, guest], myAnswer: "accepted" });
    const world = openWithMailboxes(attending, async () => [mailbox(me.address)]);
    act(() => {
      world.put("calendar_connection", "conn-1", connectionRecord({ provider }));
      world.put("calendar", "cal-1", calendarRecord({ access: "writer" }));
    });
    const card = within(await screen.findByRole("dialog", { name: attending.title }));
    await act(async () => {});
    expect(card.queryByRole("button", { name: "Edit" })).toBeNull();
    act(() =>
      world.put("calendar_event", attending.id, {
        ...attending,
        invitees: [guest],
        myAnswer: null,
        sharedOrganizer: true,
      }),
    );
    await waitFor(() => expect(card.getByRole("button", { name: "Edit" })).toBeTruthy());
  },
);

it("lets the organizer change and remove guests in the editor, but leaves a booked room as it is", async () => {
  const room = {
    name: "Kiln room",
    address: ["kiln-room", "rooms.example.invalid"].join("@"),
    role: "info",
    answer: "accepted",
    resource: true,
  } as const;
  const record = meeting({ organizer, invitees: [guest, room] });
  openWithMailboxes(record, async () => [mailbox(organizer.address)]);
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  fireEvent.click(await card.findByRole("button", { name: "Edit" }));
  const editor = within(await screen.findByRole("dialog", { name: "Edit event" }));
  expect(editor.getByRole("button", { name: `Remove ${guest.name}` })).toBeTruthy();
  expect(editor.queryByRole("button", { name: `Remove ${room.name}` })).toBeNull();
});

it("shows a booked room without a menu and explains where to change it", async () => {
  const room = {
    name: "Kiln room",
    address: ["kiln-room", "rooms.example.invalid"].join("@"),
    role: "required",
    answer: "accepted",
    resource: true,
  } as const;
  const record = meeting({ organizer, invitees: [guest, room] });
  openWithMailboxes(record, async () => [mailbox(organizer.address)]);
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  fireEvent.click(await card.findByRole("button", { name: "Edit" }));

  const editor = within(await screen.findByRole("dialog", { name: "Edit event" }));
  const roomName = editor.getByText(room.name);
  expect.soft(roomName.closest("button, [aria-haspopup]")).toBeNull();
  expect(
    editor.getByText("The room stays booked. You can only change it in Google or Outlook."),
  ).toBeTruthy();
});

it("keeps a shared event read-only when its organizer cannot be identified as this account", async () => {
  const read = vi.fn(async () => [mailbox(organizer.address)]);
  openWithMailboxes(meeting({ invitees: [guest] }), read);
  const card = await screen.findByRole("dialog", { name: "Kiln check" });
  await act(async () => {});
  expect(read).toHaveBeenCalled();
  expect(within(card).queryByRole("button", { name: "Edit" })).toBeNull();
});

it("asks the organizer before any guest update, keeps a cancelled edit, and sends only the named change", async () => {
  const record = meeting({ organizer, invitees: [guest] });
  const world = openWithMailboxes(record, async () => [mailbox(organizer.address)]);
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  world.port.verdict = () => ({ kind: "taken", write: null });
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  const title = form.getByRole("textbox", { name: "Event title" });
  fireEvent.change(title, { target: { value: "Moved firing" } });
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  const question = () => within(screen.getByRole("dialog", { name: /Morgan Glass/ }));
  expect(press).not.toHaveBeenCalled();
  fireEvent.click(question().getByRole("button", { name: "Cancel" }));
  expect((title as HTMLInputElement).value).toBe("Moved firing");
  expect(press).not.toHaveBeenCalled();
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  fireEvent.click(question().getByRole("button", { name: "Send update" }));
  await act(async () => {});
  expect(press.mock.calls).toEqual([
    [
      {
        kind: "calendar_event_update",
        scope: { kind: "record" },
        eventId: record.id,
        base: record.updatedAt,
        change: { title: "Moved firing" },
        audience: { organizer: organizer.address, guests: [guest.address] },
      },
    ],
  ]);
  expect(standingReports().join(" ")).toContain("Update sent to Morgan Glass");
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

it("requires a fresh decision when the guest list changes before confirmation", async () => {
  const record = meeting({ organizer, invitees: [guest] });
  const world = openWithMailboxes(record, async () => [mailbox(organizer.address)]);
  const press = vi.fn(async () => ({ key: "once" }));
  world.port.press = press;
  world.port.verdict = () => ({ kind: "refused", word: "version_stale", details: null });
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(form.getByRole("textbox", { name: "Event title" }), { target: { value: "Open kiln" } });
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  const first = within(screen.getByRole("dialog", { name: /Morgan Glass/ })).getByRole("button", {
    name: "Send update",
  });
  const added = { ...guest, name: "Riley Clay", address: "riley@example.test" };
  const latestRecord = meeting({
    organizer,
    invitees: [guest, added],
    updatedAt: "2026-11-16T07:30:00Z",
  });
  act(() => world.put("calendar_event", record.id, latestRecord));
  fireEvent.click(first);
  expect(press).not.toHaveBeenCalled();
  const latest = within(screen.getByRole("dialog", { name: /Riley Clay/ }));
  fireEvent.click(latest.getByRole("button", { name: "Send update" }));
  await act(async () => {});
  expect(press.mock.calls).toEqual([
    [
      {
        kind: "calendar_event_update",
        scope: { kind: "record" },
        eventId: record.id,
        base: record.updatedAt,
        change: { title: "Open kiln" },
        audience: { organizer: organizer.address, guests: [guest.address, added.address] },
      },
    ],
  ]);
  // Confirming the new audience leaves the original edit version in place for the conflict check.
  expect(form.getByText("Changed elsewhere")).toBeTruthy();
  expect(form.getByRole("button", { name: "Keep mine" })).toBeTruthy();
  expect(form.getByRole("button", { name: "Keep theirs" })).toBeTruthy();
  // Both sides stand with their whole time: two changes may differ in the end alone.
  expect(form.getByText(/^Open kiln · Mon 16 Nov, 09:00–10:00/)).toBeTruthy();
  expect(form.getByText(/^Kiln check · Mon 16 Nov, 09:00–10:00/)).toBeTruthy();
});

it("names an event over the hour the clocks repeat by both readings and its length", async () => {
  const fold = meeting({ start: utc("20261025T003000Z"), end: utc("20261025T013000Z") });
  const world = eventWorld(fold);
  mountFrame("#/cal/day/2026-10-25/e/firing", world, NONE, { words: calmail });
  expect(dayGrid().getByRole("button", { name: "Kiln check, 02:30 to 02:30, 1 hour" })).toBeTruthy();
  const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
  expect(card.getByText(/02:30–02:30 \(1 hour\)/)).toBeTruthy();
});

it("asks about an invited mailbox even when the same account owns it", async () => {
  const record = meeting({ organizer, invitees: [guest] });
  let publish!: (rows: unknown[]) => void;
  const read = vi.fn(
    () =>
      new Promise<unknown[]>((resolve) => {
        publish = resolve;
      }),
  );
  const world = openWithMailboxes(record, read);
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  const card = await screen.findByRole("dialog", { name: record.title });
  expect(read).toHaveBeenCalled();
  expect(within(card).queryByRole("button", { name: "Edit" })).toBeNull();
  await act(async () => publish([mailbox(organizer.address), mailbox(guest.address)]));
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(form.getByRole("textbox", { name: "Event title" }), { target: { value: "Moved firing" } });
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  await act(async () => {});
  expect(press).not.toHaveBeenCalled();
  const question = within(screen.getByRole("dialog", { name: /Morgan Glass/ }));
  fireEvent.click(question.getByRole("button", { name: "Send update" }));
  await act(async () => {});
  expect(press.mock.calls).toEqual([
    [
      {
        kind: "calendar_event_update",
        scope: { kind: "record" },
        eventId: record.id,
        base: record.updatedAt,
        change: { title: "Moved firing" },
        audience: { organizer: organizer.address, guests: [guest.address] },
      },
    ],
  ]);
});

it.each([
  ["caldav", "Only this event", "occurrence"],
  ["google", "This and following", "following"],
  ["microsoft", "All events", "record"],
] as const)("asks before saving an owned timed series with guests on %s", async (provider, label, scope) => {
  const at = String(Date.UTC(2026, 10, 17, 8));
  const event = meeting({
    startsAt: "2026-11-16T08:00:00Z",
    endsAt: "2026-11-16T09:00:00Z",
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
    organizer,
    invitees: [guest],
    deleteMembers: undefined,
  });
  const world = openWithMailboxes(
    event,
    async () => [mailbox(organizer.address)],
    `#/cal/week/2026-11-17/e/firing@${at}`,
  );
  act(() => world.put("calendar_connection", "conn-1", connectionRecord({ provider })));
  const press = vi.fn(async () => ({ key: "change" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(form.getByRole("textbox", { name: "Event title" }), { target: { value: "New firing" } });
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  const asks = within(screen.getByRole("dialog", { name: "Change New firing" }));
  expect(asks.getByText("Daily, 4 times")).toBeTruthy();
  fireEvent.click(asks.getByRole("menuitem", { name: new RegExp(label) }));
  const consent = () => within(screen.getByRole("dialog", { name: "Tell Morgan Glass" }));
  expect(press).not.toHaveBeenCalled();
  const reviewedAt = provider === "microsoft" ? "2026-11-16T09:00:00.000Z" : event.updatedAt;
  if (provider === "microsoft") {
    act(() => world.put("calendar_event", event.id, { ...event, updatedAt: reviewedAt }));
    fireEvent.click(consent().getByRole("button", { name: "Send update" }));
    expect(press).not.toHaveBeenCalled();
    const fresh = within(screen.getByRole("dialog", { name: "Change New firing" }));
    fireEvent.click(fresh.getByRole("menuitem", { name: new RegExp(label) }));
  }
  fireEvent.click(consent().getByRole("button", { name: "Send update" }));
  await vi.waitFor(() => {
    expect(press).toHaveBeenCalledTimes(1);
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_update",
        base: reviewedAt,
        eventId: event.id,
        scope:
          scope === "record"
            ? { kind: scope }
            : { kind: scope, at, ...(scope === "following" && { newEventId: "new" }) },
        change: { title: "New firing" },
        audience: { organizer: organizer.address, guests: [guest.address] },
      }),
    );
  });
});

it.each([
  ["caldav", "Only this event", "occurrence"],
  ["google", "This and following", "following"],
  ["microsoft", "All events", "record"],
] as const)("edits a changed occurrence with guests on %s", async (provider, label, kind) => {
  const at = String(Date.UTC(2026, 10, 17, 8));
  const recipient =
    kind === "occurrence"
      ? { ...guest, name: "Rowan Clay", address: ["rowan", "example.invalid"].join("@") }
      : guest;
  const master = meeting({
    startsAt: "2026-11-16T08:00:00Z",
    endsAt: "2026-11-16T09:00:00Z",
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
    organizer,
    invitees: [guest],
    deleteMembers:
      provider === "caldav"
        ? [
            {
              at: null,
              range: false,
              organizer: organizer.address,
              guests: [{ name: guest.name, address: guest.address }],
            },
            {
              at: Number(at),
              range: false,
              organizer: organizer.address,
              guests: [{ name: recipient.name, address: recipient.address }],
            },
          ]
        : undefined,
  });
  const exception = meeting({
    id: "firing-changed",
    recurrenceId: at,
    occurrenceAt: "2026-11-17T08:00:00Z",
    start: { ...master.start, value: "20261117T110000" },
    end: { ...master.end!, value: "20261117T120000" },
    startsAt: "2026-11-17T10:00:00Z",
    endsAt: "2026-11-17T11:00:00Z",
    title: "Special firing",
    notes: "Use the side door",
    organizer,
    invitees: [recipient],
    updatedAt: "2026-11-16T10:00:00.000Z",
  });
  const world = openWithMailboxes(
    master,
    async () => [mailbox(organizer.address)],
    `#/cal/day/2026-11-17/e/firing@${at}`,
  );
  act(() => {
    world.put("calendar_connection", "conn-1", connectionRecord({ provider }));
    world.put("calendar_event", exception.id, exception);
  });
  const press = vi.fn(async () => ({ key: "edit-changed" }));
  world.port.press = press;
  const card = within(await screen.findByRole("dialog", { name: exception.title }));
  fireEvent.click(await card.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  const title = form.getByRole("textbox", { name: "Event title" });
  expect(title).toHaveProperty("value", exception.title);
  fireEvent.change(title, { target: { value: "New firing" } });
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  const select = () => within(screen.getByRole("dialog", { name: "Change New firing" }));
  expect(select().getByText(/All events keeps its other changes/)).toBeTruthy();
  fireEvent.click(select().getByRole("menuitem", { name: new RegExp(label) }));
  const recipientLabel = provider === "caldav" ? `${guest.name} and ${recipient.name}` : recipient.name;
  const confirm = () => within(screen.getByRole("dialog", { name: `Tell ${recipientLabel}` }));
  expect(press).not.toHaveBeenCalled();
  const reviewedAt = "2026-11-16T11:00:00.000Z";
  act(() => world.put("calendar_event", exception.id, { ...exception, updatedAt: reviewedAt }));
  fireEvent.click(confirm().getByRole("button", { name: "Send update" }));
  expect(press).not.toHaveBeenCalled();
  fireEvent.click(select().getByRole("menuitem", { name: new RegExp(label) }));
  const masterAt = "2026-11-16T12:00:00.000Z";
  if (kind !== "occurrence") {
    act(() => world.put("calendar_event", master.id, { ...master, updatedAt: masterAt }));
    fireEvent.click(confirm().getByRole("button", { name: "Send update" }));
    expect(press).not.toHaveBeenCalled();
    fireEvent.click(select().getByRole("menuitem", { name: new RegExp(label) }));
  }
  fireEvent.click(confirm().getByRole("button", { name: "Send update" }));
  await vi.waitFor(() => {
    expect(press).toHaveBeenCalledTimes(1);
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_update",
        eventId: exception.id,
        base: kind === "occurrence" ? reviewedAt : `${reviewedAt}/${masterAt}`,
        scope:
          kind === "record" ? { kind } : { kind, at, ...(kind === "following" && { newEventId: "new" }) },
        change: { title: "New firing" },
        audience: {
          organizer: organizer.address,
          guests: (provider === "caldav" ? [guest.address, recipient.address] : [recipient.address]).sort(),
        },
      }),
    );
  });
});

it.each(["master", "exception"] as const)(
  "does not reapply an old edited time after the %s moves",
  async (which) => {
    const at = String(Date.UTC(2026, 10, 17, 8));
    const master = meeting({
      startsAt: "2026-11-16T08:00:00Z",
      endsAt: "2026-11-16T09:00:00Z",
      repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
    });
    const exception = meeting({
      id: "firing-changed",
      recurrenceId: at,
      occurrenceAt: "2026-11-17T08:00:00Z",
      start: { ...master.start, value: "20261117T110000" },
      end: { ...master.end!, value: "20261117T120000" },
      startsAt: "2026-11-17T10:00:00Z",
      endsAt: "2026-11-17T11:00:00Z",
      title: "Special firing",
      updatedAt: "2026-11-16T10:00:00.000Z",
    });
    const world = eventWorld(master);
    world.put("calendar_event", exception.id, exception);
    const press = vi.fn(async () => ({ key: "move-changed" }));
    world.port.press = press;
    mountFrame(`#/cal/day/2026-11-17/e/firing@${at}`, world, NONE, { words: calmail });
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const form = within(screen.getByRole("dialog", { name: "Edit event" }));
    fireEvent.change(form.getByLabelText("Start time"), { target: { value: "11:30" } });
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    const all = () => screen.queryByRole("menuitem", { name: /All events/ });
    expect(all()).toBeTruthy();
    const changed = which === "master" ? master : exception;
    act(() =>
      world.put("calendar_event", changed.id, {
        ...changed,
        start: { ...changed.start, value: which === "master" ? "20261116T091500" : "20261117T111500" },
        updatedAt: "2026-11-16T12:00:00.000Z",
      }),
    );
    fireEvent.click(all()!);
    const reasked = all();
    if (reasked) fireEvent.click(reasked);
    await act(async () => {});
    expect(press).not.toHaveBeenCalled();
    expect(form.getByText(/Open it again to see the latest version/)).toBeTruthy();
  },
);

it("edits a date added to an event by itself, or the details of all its dates", async () => {
  const at = String(Date.UTC(2026, 10, 18, 14));
  const world = eventWorld(
    meeting({
      start: utc("20261116T140000Z"),
      end: utc("20261116T143000Z"),
      startsAt: "2026-11-16T14:00:00Z",
      endsAt: "2026-11-18T14:30:00Z",
      repeat: { rules: [], added: [utc("20261118T140000Z")], excluded: [] },
    }),
  );
  world.put("calendar_connection", "conn-1", connectionRecord({ provider: "caldav" }));
  const press = vi.fn(async () => ({ key: "added-date" }));
  world.port.press = press;
  mountFrame(`#/cal/day/2026-11-18/e/firing@${at}`, world, NONE, { words: calmail });
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  expect(form.queryByRole("button", { name: "Repeat" })).toBeNull();
  // Nobody is invited, so nothing is said about invitations.
  expect(form.queryByText("This calendar does not support invitations.")).toBeNull();
  fireEvent.change(form.getByLabelText("Event title"), { target: { value: "Extra lesson" } });
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    expect.stringMatching(/^Only this event/),
    expect.stringMatching(/^All events/),
  ]);
  fireEvent.click(screen.getByRole("menuitem", { name: /Only this event/ }));
  await act(async () => {});
  expect(press.mock.calls).toEqual([
    [expect.objectContaining({ scope: { kind: "occurrence", at }, change: { title: "Extra lesson" } })],
  ]);
});

it("edits the day that stands of a cancelled series, and that day alone", async () => {
  const at = String(Date.UTC(2026, 10, 17, 8));
  const master = meeting({
    status: "cancelled",
    startsAt: "2026-11-16T08:00:00Z",
    endsAt: "2026-11-18T09:00:00Z",
    repeat: { rules: ["FREQ=DAILY;COUNT=3"], added: [], excluded: [] },
  });
  const world = eventWorld(master);
  world.put("calendar_connection", "conn-1", connectionRecord({ provider: "caldav" }));
  world.put(
    "calendar_event",
    "standing",
    meeting({
      id: "standing",
      recurrenceId: at,
      start: { ...master.start, value: "20261117T090000" },
      end: { ...master.end!, value: "20261117T100000" },
      title: "Still on",
    }),
  );
  const press = vi.fn(async () => ({ key: "standing-day" }));
  world.port.press = press;
  mountFrame(`#/cal/day/2026-11-17/e/firing@${at}`, world, NONE, { words: calmail });
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(form.getByLabelText("Event title"), { target: { value: "Still on, upstairs" } });
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  expect(screen.getAllByRole("menuitem")).toHaveLength(1);
  fireEvent.click(screen.getByRole("menuitem", { name: /Only this event/ }));
  await act(async () => {});
  expect(press.mock.calls).toEqual([
    [
      expect.objectContaining({
        eventId: "standing",
        scope: { kind: "occurrence", at },
        change: { title: "Still on, upstairs" },
      }),
    ],
  ]);
});

it.each(["google", "microsoft", "caldav", "ics"] as const)(
  "explains why a read-only recurring event is unavailable on %s",
  async (provider) => {
    const at = String(Date.UTC(2026, 10, 17));
    const world = eventWorld(
      meeting({
        start: { kind: "date", value: "20261116" },
        end: { kind: "date", value: "20261117" },
        startsAt: "2026-11-16T00:00:00Z",
        endsAt: "2026-11-21T00:00:00Z",
        repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
      }),
    );
    world.put("calendar_connection", "conn-1", connectionRecord({ provider }));
    world.put("calendar", "cal-1", calendarRecord({ access: "reader" }));
    mountFrame(`#/cal/week/2026-11-17/e/firing@${at}`, world, NONE);
    const press = vi.fn(async () => ({ key: "change" }));
    world.port.press = press;
    const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(card.getByText("View only")).toBeTruthy();
    expect(card.getByText("You can only view this calendar")).toBeTruthy();
    expect(
      card.getByText(
        provider === "ics"
          ? "This calendar is a subscription."
          : "Your calendar provider grants viewing access only.",
      ),
    ).toBeTruthy();
    expect(card.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(press).not.toHaveBeenCalled();
  },
);

it("explains why a subscribed collection inside a CalDAV account is view only", async () => {
  const world = eventWorld(meeting());
  world.put("calendar_connection", "conn-1", connectionRecord({ serverHost: "caldav.icloud.com" }));
  world.put("calendar", "cal-1", { ...calendarRecord({ access: "reader" }), subscribed: true });
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE);
  const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
  expect(card.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(card.getByText("This calendar is a subscription.")).toBeTruthy();
  expect(card.queryByText("Your calendar provider grants viewing access only.")).toBeNull();
});

it.each(["google", "microsoft"] as const)(
  "keeps a failing %s calendar locked for editing",
  async (provider) => {
    const world = eventWorld(meeting());
    world.put("calendar_connection", "conn-1", connectionRecord({ provider, status: "failing" }));
    world.put("calendar", "cal-1", calendarRecord({ access: "writer" }));
    mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE);
    const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(card.getByText("View only")).toBeTruthy();
    expect(card.queryByRole("button", { name: "Edit" })).toBeNull();
  },
);

it.each(["Only this event", "This and following", "All events"])(
  "asks which dates to change and honors %s",
  async (label) => {
    const at = String(Date.UTC(2026, 10, 17));
    const world = mirror();
    world.put("calendar_connection", "conn-1", { ...connectionRecord(), provider: "caldav" });
    world.put("calendar", "cal-1", calendarRecord());
    const event = meeting({
      start: { kind: "date", value: "20261116" },
      end: { kind: "date", value: "20261117" },
      startsAt: "2026-11-16T00:00:00Z",
      personalSeries: true,
      repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
    });
    world.put("calendar_event", event.id, event);
    const press = vi.fn(async () => ({ key: "change" }));
    world.port.press = press;
    mountFrame(`#/cal/week/2026-11-17/e/firing@${at}`, world, NONE, { words: calmail });
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const form = within(screen.getByRole("dialog", { name: "Edit event" }));
    fireEvent.change(form.getByRole("textbox", { name: "Event title" }), { target: { value: "New firing" } });
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    const question = () => within(screen.getByRole("dialog", { name: "Change New firing" }));
    expect(question().getByText("Daily, 4 times")).toBeTruthy();
    fireEvent.click(question().getByRole("button", { name: "Cancel" }));
    expect(press).not.toHaveBeenCalled();
    expect((form.getByRole("textbox", { name: "Event title" }) as HTMLInputElement).value).toBe("New firing");
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    fireEvent.click(question().getByRole("menuitem", { name: new RegExp(label) }));
    await act(async () => {});
    const scope =
      label === "All events"
        ? { kind: "record" }
        : label === "Only this event"
          ? { kind: "occurrence", at }
          : { kind: "following", at, newEventId: "new" };
    expect(press).toHaveBeenCalledTimes(1);
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_update",
        eventId: event.id,
        scope,
        change: { title: "New firing" },
        audience: { organizer: null, guests: [] },
      }),
    );
  },
);

it("opens Edit from an event with the E key and writes the changed form", async () => {
  const record = meeting();
  const { world } = open(record);
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  const card = await screen.findByRole("dialog", { name: record.title });
  const close = within(card).getByRole("button", { name: "Close" });
  close.focus();
  fireEvent.keyDown(close, { key: "e" });
  const edit = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(edit.getByRole("textbox", { name: "Event title" }), { target: { value: "Glaze check" } });
  fireEvent.click(edit.getByRole("button", { name: "Save" }));
  await act(async () => {});
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_update",
      eventId: record.id,
      change: { title: "Glaze check" },
    }),
  );
});

it("deletes the opened personal event through the calendar queue", async () => {
  const record = meeting();
  const { world } = open(record);
  const press = vi.fn(async () => ({ key: "delete" }));
  world.port.press = press;
  await screen.findByRole("dialog", { name: record.title });
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await act(async () => {});
  expect(press.mock.calls).toEqual([
    [
      {
        kind: "calendar_event_delete",
        eventId: record.id,
        base: record.updatedAt,
        scope: { kind: "record" },
      },
    ],
  ]);
  expect(screen.queryByRole("dialog", { name: record.title })).toBeNull();
});

it("withholds the move when the event cannot be copied", async () => {
  const { world } = open(meeting({ portableCopy: undefined, organizer, ownOrganizer: true }));
  act(() => {
    world.put("calendar_connection", "conn-1", connectionRecord({ provider: "google" }));
    world.put(
      "calendar_connection",
      "elsewhere",
      connectionRecord({ id: "elsewhere", provider: "microsoft" }),
    );
    world.put(
      "calendar",
      "personal",
      calendarRecord({ id: "personal", name: "Personal", connectionId: "elsewhere" }),
    );
  });
  const toolbar = within(await screen.findByRole("toolbar", { name: "Event actions" }));
  expect(toolbar.queryByRole("button", { name: "Move to another calendar" })).toBeNull();
  fireEvent.click(toolbar.getByRole("button", { name: "More" }));
  expect(screen.getByText("This event cannot move to another calendar.")).toBeTruthy();
});

it("uses a verified copy when a shared Google event has no verified organizer", async () => {
  const record = meeting();
  const { world } = open(record);
  const press = vi.fn(async () => ({ key: "move" }));
  world.port.press = press;
  world.port.verdict = () => ({ kind: "taken", write: null });
  act(() => {
    world.put("calendar_connection", "conn-1", connectionRecord({ provider: "google" }));
    world.put("calendar", "cal-1", calendarRecord({ access: "writer" }));
    world.put("calendar", "other", calendarRecord({ id: "other", name: "Other work" }));
  });
  const toolbar = within(await screen.findByRole("toolbar", { name: "Event actions" }));
  fireEvent.click(toolbar.getByRole("button", { name: "Move to another calendar" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Other work" }));
  await vi.waitFor(() =>
    expect(press.mock.calls).toEqual([
      [
        {
          kind: "calendar_event_move",
          eventId: record.id,
          base: record.updatedAt,
          toCalendarId: "other",
          copyThenRemove: true,
        },
      ],
    ]),
  );
});

it.each(["actions", "editor"] as const)("moves an owned CalDAV event from its %s", async (entry) => {
  const record = meeting({ portableCopy: undefined });
  const { world } = open(record);
  const press = vi.fn(async () => ({ key: "move" }));
  world.port.press = press;
  world.port.verdict = () => ({ kind: "taken", write: null });
  act(() => {
    world.put("calendar_connection", "conn-1", connectionRecord({ provider: "caldav" }));
    world.put("calendar", "cal-1", calendarRecord({ nativeMove: true }));
    world.put("calendar", "home", calendarRecord({ id: "home", name: "Home", nativeMove: true }));
    world.put("calendar", "reader", calendarRecord({ id: "reader", name: "Read only", access: "reader" }));
  });
  const read = within(await screen.findByRole("dialog", { name: record.title }));
  if (entry === "actions") {
    fireEvent.click(read.getByRole("button", { name: "Event actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to another calendar" }));
  } else {
    fireEvent.click(read.getByRole("button", { name: "Edit" }));
    const editor = within(await screen.findByRole("dialog", { name: "Edit event" }));
    fireEvent.click(editor.getByRole("button", { name: "Calendar" }));
  }
  const role = entry === "editor" ? "menuitemradio" : "menuitem";
  expect(screen.queryByRole(role, { name: /^Read only/ })).toBeNull();
  fireEvent.click(await screen.findByRole(role, { name: /^Home/ }));
  if (entry === "editor") fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() =>
    expect(press.mock.calls).toEqual([
      [{ kind: "calendar_event_move", eventId: record.id, base: record.updatedAt, toCalendarId: "home" }],
    ]),
  );
});

it.each(["actions", "editor"] as const)(
  "confirms a whole-series move from the %s and lets me cancel",
  async (entry) => {
    const record = meeting({
      start: { kind: "date", value: "20261116" },
      end: { kind: "date", value: "20261117" },
      startsAt: "2026-11-16T00:00:00Z",
      repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
    });
    const at = Date.UTC(2026, 10, 17);
    const world = openWithMailboxes(record, async () => [], `#/cal/week/2026-11-17/e/firing@${at}`);
    const press = vi.fn(async () => ({ key: "move" }));
    world.port.press = press;
    act(() => {
      world.put("calendar", "cal-1", calendarRecord({ nativeMove: true }));
      world.put("calendar", "home", calendarRecord({ id: "home", name: "Home", nativeMove: true }));
    });
    const choose = async () => {
      const read = within(await screen.findByRole("dialog", { name: record.title }));
      if (entry === "editor") {
        fireEvent.click(read.getByRole("button", { name: "Edit" }));
        const editor = within(screen.getByRole("dialog", { name: "Edit event" }));
        fireEvent.click(editor.getByRole("button", { name: "Calendar" }));
      } else {
        fireEvent.click(read.getByRole("button", { name: "Event actions" }));
        fireEvent.click(screen.getByRole("menuitem", { name: "Move to another calendar" }));
      }
      fireEvent.click(screen.getByRole(entry === "editor" ? "menuitemradio" : "menuitem", { name: /^Home/ }));
      if (entry === "editor") fireEvent.click(screen.getByRole("button", { name: "Save" }));
    };
    await choose();
    expect(press).not.toHaveBeenCalled();
    const question = within(screen.getByRole("dialog", { name: "Move all events to Home" }));
    fireEvent.click(question.getByRole("button", { name: "Cancel" }));
    expect(press).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Move all events to Home" })).toBeNull();
  },
);

it.each(["unchanged", "changed"] as const)(
  "reviews guests on another CalDAV occurrence before moving the series when its audience is %s",
  async (audience) => {
    const at = Date.UTC(2026, 10, 17);
    const record = meeting({
      start: { kind: "date", value: "20261116" },
      end: { kind: "date", value: "20261117" },
      startsAt: "2026-11-16T00:00:00Z",
      repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
      organizer,
      ownOrganizer: true,
      deleteScopes: ["record"],
      deleteMembers: [
        { at: null, range: false, organizer: organizer.address, guests: [] },
        { at: Date.UTC(2026, 10, 18), range: false, organizer: organizer.address, guests: [guest] },
      ],
    });
    const world = openWithMailboxes(
      record,
      async () => [mailbox(organizer.address)],
      `#/cal/week/2026-11-17/e/firing@${at}`,
    );
    const press = vi.fn(async () => ({ key: "move" }));
    world.port.press = press;
    act(() => {
      world.put("calendar", "cal-1", calendarRecord({ nativeMove: true }));
      world.put("calendar", "home", calendarRecord({ id: "home", name: "Home", nativeMove: true }));
    });
    const read = within(await screen.findByRole("dialog", { name: record.title }));
    fireEvent.click(read.getByRole("button", { name: "Edit" }));
    const editor = within(screen.getByRole("dialog", { name: "Edit event" }));
    fireEvent.click(editor.getByRole("button", { name: "Calendar" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Home/ }));
    fireEvent.click(editor.getByRole("button", { name: "Save" }));
    const question = within(screen.getByRole("dialog", { name: "Move all events to Home" }));
    expect(question.getByText(/Morgan Glass/)).toBeTruthy();
    expect(press).not.toHaveBeenCalled();
    if (audience === "changed") {
      act(() =>
        world.put("calendar_event", record.id, {
          ...record,
          deleteMembers: record.deleteMembers?.slice(0, 1),
        }),
      );
    }
    const confirmation = within(screen.getByRole("dialog", { name: "Move all events to Home" }));
    fireEvent.click(confirmation.getByRole("button", { name: "Move" }));
    if (audience === "changed") {
      await vi.waitFor(() =>
        expect(standingReports().join(" ")).toContain(
          "The event has changed. Open it again to see the latest version",
        ),
      );
      expect(press).not.toHaveBeenCalled();
      return;
    }
    await vi.waitFor(() =>
      expect(press).toHaveBeenCalledWith({
        kind: "calendar_event_move",
        eventId: record.id,
        base: record.updatedAt,
        toCalendarId: "home",
        audience: { organizer: organizer.address, guests: [guest.address] },
      }),
    );
  },
);

it.each(["non-default event", "changed occurrence", "excluded date"] as const)(
  "withholds Google destinations for a %s",
  async (restriction) => {
    const record = meeting({
      organizer,
      ownOrganizer: true,
      portableCopy: restriction === "non-default event" ? undefined : true,
      ...(restriction !== "non-default event" && {
        googleDefaultEvent: true as const,
        start: { kind: "date", value: "20261116" } as const,
        end: { kind: "date", value: "20261117" } as const,
        startsAt: "2026-11-16T00:00:00Z",
        repeat: {
          rules: ["FREQ=DAILY;COUNT=4"],
          added: [],
          excluded: restriction === "excluded date" ? [{ kind: "date" as const, value: "20261118" }] : [],
        },
        deleteScopes: ["record"],
        deleteMembers: [
          { at: null, range: false, organizer: organizer.address, guests: [] },
          ...(restriction === "changed occurrence"
            ? [{ at: Date.UTC(2026, 10, 18), range: false, organizer: organizer.address, guests: [] }]
            : []),
        ],
      }),
    });
    const world = openWithMailboxes(
      record,
      async () => [mailbox(organizer.address)],
      record.repeat ? `#/cal/week/2026-11-17/e/firing@${Date.UTC(2026, 10, 17)}` : undefined,
    );
    act(() => {
      world.put("calendar_connection", "conn-1", connectionRecord({ provider: "google" }));
      world.put("calendar", "home", calendarRecord({ id: "home", name: "Home" }));
    });
    const read = within(await screen.findByRole("dialog", { name: record.title }));
    fireEvent.click(read.getByRole("button", { name: "Event actions" }));
    expect(screen.queryByRole("menuitem", { name: "Move to another calendar" })).toBeNull();
    expect(screen.getByText("This event cannot move to another calendar.")).toBeTruthy();
  },
);

it("moves an event to another writable calendar of its Google connection", async () => {
  const record = meeting({
    organizer,
    ownOrganizer: true,
    googleDefaultEvent: true,
    portableCopy: undefined,
  });
  const { world } = open(record);
  const press = vi.fn(async () => ({ key: "move" }));
  world.port.press = press;
  world.port.verdict = () => ({ kind: "taken", write: null });
  act(() => {
    world.put("calendar_connection", "conn-1", connectionRecord({ provider: "google" }));
    world.put(
      "calendar_connection",
      "elsewhere",
      connectionRecord({ id: "elsewhere", provider: "microsoft" }),
    );
    world.put("calendar", "other", calendarRecord({ id: "other", name: "Other work" }));
    world.put(
      "calendar",
      "read-only",
      calendarRecord({ id: "read-only", name: "Read only", access: "reader" }),
    );
    world.put(
      "calendar",
      "elsewhere",
      calendarRecord({ id: "elsewhere", name: "Other account", connectionId: "elsewhere" }),
    );
  });
  await screen.findByRole("dialog", { name: record.title });
  const move = screen.getByRole("button", { name: "Move to another calendar" });
  move.focus();
  fireEvent.keyDown(move, { key: "m" });
  const menu = within(screen.getByRole("menu", { name: "Move to another calendar" }));
  expect(menu.queryByRole("menuitem", { name: "Read only" })).toBeNull();
  expect(menu.queryByRole("menuitem", { name: "Other account" })).toBeNull();
  fireEvent.click(menu.getByRole("menuitem", { name: "Other work" }));
  await act(async () => {});
  expect(press.mock.calls).toEqual([
    [{ kind: "calendar_event_move", eventId: record.id, base: record.updatedAt, toCalendarId: "other" }],
  ]);
  expect(standingReports().join(" ")).toContain("Other work");
});

it.each(["card", "context"])("groups the direct %s move menu by connected account", async (entry) => {
  const record = meeting();
  const world = eventWorld(record);
  world.put("calendar_connection", "conn-1", connectionRecord({ provider: "microsoft" }));
  world.put("calendar_connection", "other", connectionRecord({ id: "other", provider: "caldav" }));
  world.put("calendar", "annex", calendarRecord({ id: "annex", name: "Annex" }));
  world.put(
    "calendar",
    "workshop",
    calendarRecord({ id: "workshop", name: "Workshop", connectionId: "other" }),
  );
  world.put("calendar", "yard", calendarRecord({ id: "yard", name: "Yard" }));
  const press = vi.fn(async () => ({ key: "move" }));
  world.port.press = press;
  world.port.verdict = () => ({ kind: "taken", write: null });

  if (entry === "card") {
    mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE);
    fireEvent.click(await screen.findByRole("button", { name: "Move to another calendar" }));
  } else {
    mountFrame("#/cal/day/2026-11-16", world, NONE);
    fireEvent.contextMenu(dayGrid().getByRole("button", { name: /^Kiln check/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to another calendar" }));
  }

  const menu = within(await screen.findByRole("menu", { name: "Move to another calendar" }));
  const choices = ["Annex", "Yard", "Workshop"].map((name) => menu.getByRole("menuitem", { name }));
  expect(menu.getAllByRole("menuitem")).toEqual(choices);
  expect(within(choices[0]!).getByText("Microsoft 365")).toBeTruthy();
  expect(within(choices[1]!).getByText("Microsoft 365")).toBeTruthy();
  expect(within(choices[2]!).getByText("CalDAV")).toBeTruthy();
  fireEvent.click(choices[2]!);
  await waitFor(() =>
    expect(press).toHaveBeenCalledWith({
      kind: "calendar_event_move",
      eventId: record.id,
      base: record.updatedAt,
      toCalendarId: "workshop",
      copyThenRemove: true,
    }),
  );
});

it("moves an opened event by fifteen minutes with Shift and an arrow", async () => {
  const record = meeting();
  const { world } = open(record);
  const press = vi.fn(async () => ({ key: "move" }));
  world.port.press = press;
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  const close = card.getByRole("button", { name: "Close" });
  close.focus();
  fireEvent.keyDown(close, { key: "ArrowDown", shiftKey: true });
  await act(async () => {});
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_update",
      eventId: record.id,
      base: record.updatedAt,
      change: {
        start: { ...record.start, value: "20261116T091500" },
        end: { ...record.end, value: "20261116T101500" },
      },
    }),
  );
});

it("lets the calendar app review and send a saved time proposal under its original key", async () => {
  const record = meeting({ organizer, invitees: [guest], myAnswer: "none" });
  const world = eventWorld(record);
  const review = vi.fn(async () => true);
  world.port.reviewProposal = review;
  world.port.recoveredProposals = () => [
    {
      key: "original",
      needsReview: true,
      act: {
        kind: "calendar_event_propose",
        recordId: record.id,
        base: record.updatedAt,
        occurrence: "",
        start: { kind: "instant", value: "20261116T090000Z" },
        end: { kind: "instant", value: "20261116T103000Z" },
      },
    },
  ];
  mountFrame("#/cal/week/2026-11-16", world, NONE, { calendarOnly: true, words: invitationsEn });
  const recovered = within(await screen.findByRole("region", { name: "Unsent time proposals" }));
  expect(recovered.getByText(record.title)).toBeTruthy();
  expect(recovered.getByText(/10:00.*11:30/)).toBeTruthy();
  expect(review).not.toHaveBeenCalled();
  const send = recovered.getByRole("button", { name: "Send proposal" });
  expect(send.classList.contains("oh-button")).toBe(true);
  expect(recovered.getByRole("button", { name: /Discard/ }).classList.contains("oh-button")).toBe(true);
  fireEvent.click(send);
  expect(review).toHaveBeenCalledWith("original", true);
});

it.each(["caldav", "google", "microsoft"] as const)(
  "opens editing and moves an event on a shared writable %s calendar",
  async (provider) => {
    const record = meeting({
      organizer: { address: ["sharer", "example.test"].join("@"), name: "Other organizer" },
    });
    const world = eventWorld(record);
    world.put("calendar_connection", "conn-1", connectionRecord({ provider }));
    world.put("calendar", "cal-1", calendarRecord({ access: "writer" }));
    const press = vi.fn(async () => ({ key: "move" }));
    world.port.press = press;
    mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: calmail });
    const card = within(await screen.findByRole("dialog", { name: record.title }));
    expect(card.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(card.queryByText("View only")).toBeNull();
    const close = card.getByRole("button", { name: "Close" });
    close.focus();
    fireEvent.keyDown(close, { key: "ArrowDown", shiftKey: true });
    await act(async () => {});
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_update",
        eventId: record.id,
        change: {
          start: { ...record.start, value: "20261116T091500" },
          end: { ...record.end, value: "20261116T101500" },
        },
      }),
    );
  },
);

it("edits and reschedules a shared CalDAV event with guests and no organizer", async () => {
  const record = meeting({ organizer: null, invitees: [guest], sharedWithoutOrganizer: true });
  const world = eventWorld(record);
  world.put("calendar_connection", "conn-1", connectionRecord({ provider: "caldav" }));
  world.put("calendar", "cal-1", calendarRecord({ access: "writer" }));
  const press = vi.fn(async () => ({ key: "move" }));
  world.port.press = press;
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: calmail });
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  expect(card.getByRole("button", { name: "Edit" })).toBeTruthy();
  fireEvent.click(card.getByRole("button", { name: "Edit" }));
  const editor = within(await screen.findByRole("dialog", { name: "Edit event" }));
  expect(editor.getByText(guest.name!)).toBeTruthy();
  expect(editor.queryByRole("button", { name: guest.name! })).toBeNull();
  expect(editor.queryByRole("button", { name: /add invitees|remove .*guest/i })).toBeNull();
  fireEvent.click(editor.getByRole("button", { name: "Cancel", exact: true }));
  const close = within(screen.getByRole("dialog", { name: record.title })).getByRole("button", {
    name: "Close",
  });
  close.focus();
  fireEvent.keyDown(close, { key: "ArrowDown", shiftKey: true });
  await act(async () => {});
  expect(screen.queryByRole("button", { name: "Send update", exact: true })).toBeNull();
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_update",
      eventId: record.id,
      change: {
        start: { ...record.start, value: "20261116T091500" },
        end: { ...record.end, value: "20261116T101500" },
      },
    }),
  );
});

it("opens the editor for a guestless annual all-day event on a write-shared CalDAV calendar", async () => {
  const at = String(Date.UTC(2026, 11, 26));
  const record = meeting({
    start: { kind: "date", value: "20261226" },
    end: { kind: "date", value: "20261227" },
    startsAt: "2026-12-26T00:00:00Z",
    endsAt: "2026-12-27T00:00:00Z",
    repeat: { rules: ["FREQ=YEARLY"], added: [], excluded: [] },
    deleteMembers: [{ at: null, range: false, organizer: null, guests: [] }],
  });
  const world = eventWorld(record);
  world.put("calendar_connection", "conn-1", connectionRecord({ serverHost: "caldav.icloud.com" }));
  world.put("calendar", "cal-1", calendarRecord({ access: "writer" }));
  const press = vi.fn(async () => ({ key: "change" }));
  world.port.press = press;
  mountFrame(`#/cal/week/2026-12-26/e/firing@${at}`, world, NONE, { words: calmail });
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  fireEvent.click(card.getByRole("button", { name: "Edit" }));
  const editor = within(await screen.findByRole("dialog", { name: "Edit event" }));
  fireEvent.change(editor.getByRole("textbox", { name: "Event title" }), {
    target: { value: "Annual review" },
  });
  fireEvent.click(editor.getByRole("button", { name: "Save" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /All events/ }));
  await act(async () => {});
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_update",
      scope: { kind: "record" },
      change: { title: "Annual review" },
      audience: { organizer: null, guests: [] },
    }),
  );
});

it.each(["owner", "writer", "reader"] as const)(
  "shows editing controls according to %s access when the invitation address is unknown",
  async (access) => {
    const record = meeting({ organizer, invitees: [guest] });
    const world = openWithMailboxes(record, async () => []);
    await act(async () => world.put("calendar", "cal-1", calendarRecord({ access })));
    const press = vi.fn(async () => ({ key: "move" }));
    world.port.press = press;
    const card = within(await screen.findByRole("dialog", { name: record.title }));
    const edit = card.queryByRole("button", { name: "Edit" });
    if (access === "writer") {
      expect(edit).toBeTruthy();
      expect(screen.getByRole("button", { name: "Cancel event" })).toBeTruthy();
    } else {
      expect(edit).toBeNull();
      expect(screen.queryByRole("button", { name: /^(Delete|Cancel event)$/ })).toBeNull();
      const close = card.getByRole("button", { name: "Close" });
      close.focus();
      fireEvent.keyDown(close, { key: "ArrowDown", shiftKey: true });
      await act(async () => {});
      expect(press).not.toHaveBeenCalled();
    }
  },
);

it("keeps answer controls off an event with an own invitee on a writable shared calendar, and lets it be edited", async () => {
  const record = meeting({ organizer, invitees: [guest], myAnswer: "none" });
  const world = openWithMailboxes(record, async () => [mailbox(guest.address)]);
  await act(async () => world.put("calendar", "cal-1", calendarRecord({ access: "writer" })));
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  expect(screen.queryByRole("button", { name: "Yes" })).toBeNull();
  expect(screen.queryByRole("button", { name: "No" })).toBeNull();
  expect(screen.queryByText("To answer")).toBeNull();
  expect(card.getByRole("button", { name: "Edit" })).toBeTruthy();
});

const sharer = { address: ["sharer", "example.test"].join("@"), name: "Other member" };
it.each([
  ["an own invitee and an organizer under an address the account does not hold", { organizer: sharer }],
  ["an own invitee and an organizer line that names no mail address", { ownOrganizer: false }],
  ["an own invitee who already answered", { organizer: sharer, myAnswer: "accepted" }],
  ["guests, an unreadable organizer and no own invitee", { ownOrganizer: false, myAnswer: null }],
] as const)("edits and deletes an event on a writable shared calendar with %s", async (_shape, over) => {
  const record = meeting({ organizer: null, invitees: [guest], myAnswer: "none", ...over });
  const world = openWithMailboxes(record, async () => [mailbox(guest.address)]);
  await act(async () => world.put("calendar", "cal-1", calendarRecord({ access: "writer" })));
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  expect(screen.queryByRole("button", { name: /^(Yes|Maybe|No)$/ })).toBeNull();
  expect(screen.queryByText("To answer")).toBeNull();
  expect(card.queryByText("View only")).toBeNull();
  expect(screen.getByRole("button", { name: /^(Delete|Cancel event)$/ })).toBeTruthy();
  fireEvent.click(card.getByRole("button", { name: "Edit" }));
  const form = within(await screen.findByRole("dialog", { name: "Edit event" }));
  fireEvent.change(form.getByRole("textbox", { name: "Event title" }), { target: { value: "Moved" } });
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  await act(async () => {});
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_update",
      eventId: record.id,
      change: { title: "Moved" },
    }),
  );
});

it.each([
  ["Only this event", (at: string) => ({ kind: "occurrence", at })],
  ["All events", () => ({ kind: "record" })],
] as const)(
  "edits %s of a weekly series another member organized on a writable shared calendar",
  async (choice, scopeOf) => {
    const at = String(Date.UTC(2026, 10, 23, 8));
    const record = meeting({
      organizer: sharer,
      invitees: [guest],
      myAnswer: "none",
      repeat: { rules: ["FREQ=WEEKLY"], added: [], excluded: [] },
      deleteMembers: [
        {
          at: null,
          range: false,
          organizer: sharer.address,
          guests: [{ address: guest.address, name: guest.name }],
        },
      ],
    });
    const world = openWithMailboxes(
      record,
      async () => [mailbox(guest.address)],
      `#/cal/week/2026-11-23/e/firing@${at}`,
    );
    await act(async () => world.put("calendar", "cal-1", calendarRecord({ access: "writer" })));
    const press = vi.fn(async () => ({ key: "change" }));
    world.port.press = press;
    const card = within(await screen.findByRole("dialog", { name: record.title }));
    expect(screen.queryByRole("button", { name: /^(Yes|Maybe|No)$/ })).toBeNull();
    fireEvent.click(card.getByRole("button", { name: "Edit" }));
    const editor = within(await screen.findByRole("dialog", { name: "Edit event" }));
    fireEvent.change(editor.getByRole("textbox", { name: "Event title" }), { target: { value: "Moved" } });
    fireEvent.click(editor.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: new RegExp(choice) }));
    await act(async () => {});
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_update",
        eventId: record.id,
        scope: scopeOf(at),
        change: { title: "Moved" },
        audience: { organizer: sharer.address, guests: [guest.address] },
      }),
    );
  },
);

it("keeps an invitation from someone else on the account's own calendar to answer, not to edit", async () => {
  const record = meeting({ organizer: sharer, invitees: [guest], myAnswer: "none" });
  const world = openWithMailboxes(record, async () => [mailbox(guest.address)]);
  await act(async () => world.put("calendar", "cal-1", calendarRecord({ access: "owner" })));
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  expect(await screen.findByRole("button", { name: "Yes" })).toBeTruthy();
  expect(card.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^(Delete|Cancel event)$/ })).toBeNull();
});

it("answers a confirmed invitation from the calendar-only event card", async () => {
  const record = meeting({ organizer, invitees: [guest], myAnswer: "none" });
  const world = eventWorld(record);
  world.put("calendar", "cal-1", calendarRecord({ access: "owner" }));
  const press = vi.fn(async () => ({ key: "answer" }));
  world.port.press = press;
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { calendarOnly: true, words: invitationsEn });
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  fireEvent.click(card.getByRole("button", { name: "Yes" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_answer",
      eventId: record.id,
      answer: "accepted",
    }),
  );
});

it.each(["caldav", "google", "microsoft"] as const)(
  "offers Delete on a writable shared %s series occurrence once the feed serves its scopes",
  async (provider) => {
    const at = Date.UTC(2026, 10, 16, 8);
    const record = meeting({
      organizer,
      repeat: { rules: ["FREQ=WEEKLY;COUNT=10"], added: [], excluded: [] },
      deleteScopes: undefined,
      deleteMembers: undefined,
    });
    const world = eventWorld(record);
    world.put("calendar_connection", "conn-1", connectionRecord({ provider }));
    world.put("calendar", "cal-1", calendarRecord({ access: "reader" }));
    mountFrame(`#/cal/week/2026-11-16/e/firing@${at}`, world, NONE, { words: calmail });
    await screen.findByRole("dialog", { name: record.title });
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    await act(async () => {
      world.put("calendar", "cal-1", calendarRecord({ access: "writer" }));
      world.put("calendar_event", record.id, {
        ...record,
        deleteScopes: ["record"],
        deleteMembers: [{ at: null, range: false, organizer: organizer.address, guests: [] }],
      });
    });
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    expect(
      within(screen.getByRole("dialog", { name: /^Delete / })).getByRole("menuitem", { name: "All events" }),
    ).toBeTruthy();
  },
);

it.each(["week", "day", "guest confirmation", "invitee", "escape", "changed occurrence"])(
  "keeps a calendar drag usable with another event selected: %s",
  async (scenario) => {
    const changed = scenario === "changed occurrence";
    const invited = scenario === "guest confirmation";
    const invitee = scenario === "invitee";
    const view = scenario === "day" ? "day" : "week";
    const selected = meeting();
    const target = meeting({
      id: "workshop",
      uid: "workshop",
      title: "Workshop",
      start: { kind: "zoned", value: "20261116T110000", zone: ZURICH },
      end: { kind: "zoned", value: "20261116T120000", zone: ZURICH },
      ...((invited || changed) && { organizer, invitees: [guest] }),
      ...(changed && {
        recurrenceId: String(Date.UTC(2026, 10, 16, 8)),
        occurrenceAt: "2026-11-16T08:00:00Z",
      }),
      ...(invitee && {
        organizer: { address: guest.address, name: guest.name },
        invitees: [{ ...guest, ...organizer }],
        myAnswer: "accepted" as const,
      }),
    });
    const world = openWithMailboxes(
      selected,
      async () => [mailbox(organizer.address)],
      `#/cal/${view}/2026-11-16/e/${selected.id}`,
    );
    const press = vi.fn(async () => ({ key: "move" }));
    world.port.press = press;
    if (invited || changed) world.port.verdict = () => ({ kind: "taken", write: null });
    act(() => {
      if (changed)
        world.put(
          "calendar_event",
          "workshop-series",
          meeting({
            id: "workshop-series",
            uid: target.uid,
            startsAt: "2026-11-16T08:00:00Z",
            endsAt: "2026-11-16T09:00:00Z",
            repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
          }),
        );
      if (changed) world.put("calendar_connection", "conn-1", connectionRecord({ provider: "google" }));
      world.put("calendar_event", target.id, target);
    });
    await act(async () => {});
    const event = (view === "day" ? dayGrid() : screen).getByRole("button", { name: /^Workshop/ });
    const column = event.closest<HTMLElement>('[data-cal-drop-kind="time"]')!;
    vi.spyOn(column, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ width: 140, height: 1440 }));
    vi.spyOn(column, "clientHeight", "get").mockReturnValue(1440);
    vi.stubGlobal("PointerEvent", MouseEvent);
    const old = Object.getOwnPropertyDescriptor(document, "elementsFromPoint");
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [column] });
    const pointer = (node: EventTarget, type: string, y: number) =>
      fireEvent(
        node,
        Object.assign(new MouseEvent(type, { bubbles: true, clientX: 70, clientY: y }), {
          pointerId: 1,
          pointerType: "mouse",
        }),
      );
    try {
      pointer(event, "pointerdown", 674);
      pointer(document, "pointermove", 708);
      if (invitee) {
        expect(within(column).queryByText("11:30")).toBeNull();
        pointer(document, "pointerup", 708);
        expect(press).not.toHaveBeenCalled();
        fireEvent.click(event);
        const read = within(await screen.findByRole("dialog", { name: "Workshop" }));
        expect(read.getByText("The organizer sets the time")).toBeTruthy();
        return;
      }
      expect(within(column).getByText("11:30")).toBeTruthy();
      expect(press).not.toHaveBeenCalled();
      if (scenario === "escape") {
        fireEvent.keyDown(document, { key: "Escape" });
        expect(within(column).queryByText("11:30")).toBeNull();
      }
      pointer(document, "pointerup", 708);
      if (scenario === "escape") {
        expect(press).not.toHaveBeenCalled();
        expect(screen.getByRole("dialog", { name: selected.title })).toBeTruthy();
        return;
      }
      if (changed) {
        expect(press).not.toHaveBeenCalled();
        const ask = within(await screen.findByRole("dialog", { name: /^Move to / }));
        fireEvent.click(ask.getByRole("menuitem", { name: /Only this event/ }));
      }
      if (invited || changed) {
        const ask = within(await screen.findByRole("dialog", { name: "Tell Morgan Glass" }));
        expect(press).not.toHaveBeenCalled();
        fireEvent.click(ask.getByRole("button", { name: "Send update" }));
      }
      await vi.waitFor(() =>
        expect(press.mock.calls).toEqual([
          [
            expect.objectContaining({
              kind: "calendar_event_update",
              eventId: target.id,
              change: {
                start: { ...target.start, value: "20261116T113000" },
                end: { ...target.end, value: "20261116T123000" },
              },
            }),
          ],
        ]),
      );
      if (invited || changed) {
        await vi.waitFor(() => expect(standingReports().join(" ")).toContain("Update sent to Morgan Glass"));
        expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
      }
    } finally {
      vi.unstubAllGlobals();
      if (old) Object.defineProperty(document, "elementsFromPoint", old);
      else Reflect.deleteProperty(document, "elementsFromPoint");
    }
  },
);

it.each(["the empty slot", "the time axis", "another event"])(
  "an open calendar card yields to %s without opening a draft",
  async (where) => {
    const selected = meeting();
    const world = eventWorld(selected);
    const target = meeting({ id: "workshop", uid: "workshop", title: "Workshop" });
    world.put("calendar_event", target.id, target);
    const { address } = mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE);
    const press = vi.fn();
    world.port.press = press;
    await screen.findByRole("dialog", { name: selected.title });
    const targetElement =
      where === "another event"
        ? screen.getByRole("button", { name: /^Workshop/ })
        : where === "the empty slot"
          ? screen.getByRole("group", { name: /Tue/ })
          : document.querySelector(".oh-tg-axis")!;
    fireEvent.pointerDown(targetElement, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(targetElement, { button: 0, pointerId: 1 });
    fireEvent.click(targetElement);
    expect(screen.queryByRole("dialog", { name: selected.title })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
    expect(press).not.toHaveBeenCalled();
    if (where === "another event") expect(screen.getByRole("dialog", { name: target.title })).toBeTruthy();
    else expect(address.read()).toBe("#/cal/week/2026-11-16");
  },
);

it.each([
  ["090000", "100000", "100000", "110000", "move"],
  ["090000", "100000", "100000", "110000", "copy"],
  ["090000", "100000", "100000", "110000", "release"],
  ["090700", "100700", "100000", "110000", "move"],
])(
  "drags a week event from %s–%s to %s–%s, keeping its length on %s",
  async (start, end, toStart, toEnd, mode) => {
    const record = meeting({
      start: { kind: "zoned", zone: ZURICH, value: `20261116T${start}` },
      end: { kind: "zoned", zone: ZURICH, value: `20261116T${end}` },
    });
    const world = eventWorld(record);
    const press = vi.fn(async () => ({ key: "move" }));
    world.port.press = press;
    mountFrame("#/cal/week/2026-11-16", world, NONE);
    const chip = await screen.findByRole("button", { name: /^Kiln check/ });
    const nextDay = screen.getByRole("group", { name: /Tue/ });
    const bounds = () => ({ top: 0, height: 1440 }) as DOMRect;
    vi.spyOn(chip.parentElement!, "getBoundingClientRect").mockImplementation(bounds);
    vi.spyOn(nextDay, "getBoundingClientRect").mockImplementation(bounds);
    const hit = vi.fn().mockReturnValue(nextDay);
    const originalHit = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: hit });
    let altKey = mode !== "move";
    const pointer = (target: EventTarget, type: string, x: number, y: number) =>
      fireEvent(
        target,
        Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, altKey }), {
          pointerId: 1,
          pointerType: "mouse",
        }),
      );
    try {
      pointer(chip, "pointerdown", 100, 540);
      pointer(chip, "pointermove", 220, 600);
      if (altKey) expect(screen.getByText("Copy event")).toBeTruthy();
      if (mode === "release") {
        altKey = false;
        fireEvent.keyUp(document, { key: "Alt" });
        expect(screen.queryByText("Copy event")).toBeNull();
      }
      pointer(chip, "pointerup", 220, 600);
      await act(async () => {});
    } finally {
      if (originalHit) Object.defineProperty(document, "elementFromPoint", originalHit);
      else Reflect.deleteProperty(document, "elementFromPoint");
    }
    if (altKey) {
      expect(press.mock.calls).toEqual([
        [
          expect.objectContaining({
            kind: "calendar_event_create",
            eventId: "new",
            calendarId: record.calendarId,
            event: expect.objectContaining({
              start: { ...record.start, value: `20261117T${toStart}` },
              end: { ...record.end, value: `20261117T${toEnd}` },
              invitees: [],
            }),
          }),
        ],
      ]);
      return;
    }
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_update",
        eventId: record.id,
        base: record.updatedAt,
        change: {
          start: { ...record.start, value: `20261117T${toStart}` },
          end: { ...record.end, value: `20261117T${toEnd}` },
        },
      }),
    );
  },
);

it.each(["single", "repeating", "cancelled"] as const)(
  "preserves feedback when a %s drag reaches a skipped hour",
  async (kind) => {
    vi.setSystemTime(new Date("2026-03-29T09:00:00Z"));
    const world = eventWorld(
      meeting({
        start: { kind: "zoned", value: "20260329T013000", zone: ZURICH },
        end: { kind: "zoned", value: "20260329T033000", zone: ZURICH },
        startsAt: "2026-03-29T00:30:00.000Z",
        endsAt: "2026-03-29T01:30:00.000Z",
        repeat: kind === "repeating" ? { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] } : null,
      }),
    );
    const press = vi.fn(async () => ({ key: "move" }));
    world.port.press = press;
    mountFrame("#/cal/week/2026-03-29", world, NONE, { words: calmail });
    const column = screen.getByRole("group", { name: /Sunday,? 29 March/ });
    const chip = within(column).getByRole("button", { name: /^Kiln check/ });
    vi.spyOn(column, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ width: 140, height: 1440 }));
    const originalHit = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => column });
    const pointer = (type: string, y: number) =>
      fireEvent(
        chip,
        Object.assign(new MouseEvent(type, { bubbles: true, clientX: 100, clientY: y }), {
          pointerId: 1,
          pointerType: "mouse",
        }),
      );
    try {
      pointer("pointerdown", 90);
      pointer("pointermove", 105);
      expect(standingReports().join(" ")).toMatch(/01:45/);
      pointer("pointermove", 150);
      expect(standingReports().join(" ")).not.toMatch(/01:45|02:30/);

      if (kind === "cancelled") fireEvent.keyDown(chip, { key: "Escape" });
      pointer("pointerup", 150);
      expect(press).not.toHaveBeenCalled();
      if (kind === "repeating") {
        const prompt = within(screen.getByRole("dialog", { name: /Move to/ }));
        fireEvent.click(prompt.getByRole("menuitem", { name: "Only this event" }));
      }

      const message = eventEn.event.refusal.invalid.replace(/\.$/, "");
      if (kind === "cancelled") {
        expect(standingReports().join(" ")).not.toContain(message);
      } else {
        await vi.waitFor(() => expect(standingReports().join(" ")).toContain(message));
      }
      expect(press).not.toHaveBeenCalled();
    } finally {
      if (originalHit) Object.defineProperty(document, "elementFromPoint", originalHit);
      else Reflect.deleteProperty(document, "elementFromPoint");
    }
  },
);

it("asks which dates to delete when the open occurrence has been changed", async () => {
  const at = String(Date.UTC(2026, 10, 17));
  const series = meeting({
    start: { kind: "date", value: "20261116" },
    end: { kind: "date", value: "20261117" },
    startsAt: "2026-11-16T00:00:00Z",
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
  });
  const occurrence = meeting({
    id: "firing-changed",
    recurrenceId: at,
    occurrenceAt: "2026-11-17T00:00:00Z",
    start: { kind: "date", value: "20261117" },
    end: { kind: "date", value: "20261118" },
    title: "Later kiln check",
  });
  const world = eventWorld(series);
  const press = vi.fn(async () => ({ key: "delete" }));
  world.port.press = press;
  world.put("calendar_event", occurrence.id, occurrence);
  mountFrame(`#/cal/week/2026-11-17/e/firing@${at}`, world, NONE, { words: calmail });
  const card = within(await screen.findByRole("dialog", { name: occurrence.title }));
  const close = card.getByRole("button", { name: "Close" });
  act(() => world.put("calendar_event", occurrence.id, { ...occurrence, organizer, invitees: [guest] }));
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  fireEvent.keyDown(close, { key: "Delete" });
  expect(press).not.toHaveBeenCalled();
  act(() => world.put("calendar_event", occurrence.id, occurrence));
  fireEvent.keyDown(close, { key: "Delete" });
  const choice = within(screen.getByRole("dialog", { name: /^Delete / }));
  expect(press).not.toHaveBeenCalled();
  fireEvent.click(choice.getByRole("menuitem", { name: /Only this event/ }));
  await act(async () => {});
  expect(press.mock.calls).toEqual([
    [
      {
        kind: "calendar_event_delete",
        eventId: series.id,
        base: series.updatedAt,
        scope: { kind: "occurrence", at },
        audience: { organizer: null, guests: [] },
      },
    ],
  ]);
});

it("does not use a cancellation confirmed for an earlier guest list", async () => {
  const record = meeting({ organizer, invitees: [guest] });
  const world = openWithMailboxes(record, async () => [mailbox(organizer.address)]);
  const press = vi.fn(async () => ({ key: "delete" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Cancel event" }));
  const confirmation = within(screen.getByRole("dialog", { name: /Morgan Glass/ }));
  expect(press).not.toHaveBeenCalled();
  const otherGuest = { ...guest, address: "later@example.invalid", name: "Another guest" };
  act(() =>
    world.put("calendar_event", record.id, {
      ...record,
      invitees: [guest, otherGuest],
    }),
  );
  fireEvent.click(confirmation.getByRole("button", { name: "Send cancellation" }));
  await act(async () => {});
  expect(press).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog", { name: record.title })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel event" }));
  const current = within(screen.getByRole("dialog", { name: /Another guest/ }));
  fireEvent.click(current.getByRole("button", { name: "Send cancellation" }));
  await act(async () => {});
  expect(press.mock.calls).toEqual([
    [
      {
        kind: "calendar_event_delete",
        eventId: record.id,
        base: record.updatedAt,
        scope: { kind: "record" },
        audience: { organizer: organizer.address, guests: [guest.address, otherGuest.address].sort() },
      },
    ],
  ]);
});

it("keeps read-only events and invitations free of destructive shortcuts", async () => {
  const record = meeting({ organizer, myAnswer: "accepted" });
  const { world } = open(record);
  const press = vi.fn(async () => ({ key: "any" }));
  world.port.press = press;
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  const close = card.getByRole("button", { name: "Close" });
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Move to another calendar" })).toBeNull();
  fireEvent.keyDown(close, { key: "Backspace" });
  fireEvent.keyDown(close, { key: "ArrowRight", shiftKey: true });
  act(() => {
    world.put("calendar_event", record.id, meeting());
    world.put("calendar", "cal-1", calendarRecord({ access: "reader" }));
  });
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  fireEvent.keyDown(close, { key: "Delete" });
  expect(press).not.toHaveBeenCalled();
});

it("withdraws a guest cancellation when the calendar becomes busy-only", async () => {
  const record = meeting({ organizer, invitees: [guest] });
  const world = openWithMailboxes(record, async () => [mailbox(organizer.address)]);
  const press = vi.fn(async () => ({ key: "delete" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Cancel event" }));
  expect(screen.getByRole("dialog", { name: /Morgan Glass/ })).toBeTruthy();
  act(() => world.put("calendar", "cal-1", calendarRecord({ access: "busy" })));
  expect(screen.queryByRole("dialog", { name: /Morgan Glass/ })).toBeNull();
  expect(press).not.toHaveBeenCalled();
});

it.each([
  ["Only this event", "occurrence"],
  ["This and following", "following"],
])("deletes %s from the later date governed by a range override", async (label, kind) => {
  const at = String(Date.UTC(2026, 10, 18));
  const series = meeting({
    start: { kind: "date", value: "20261116" },
    end: { kind: "date", value: "20261117" },
    startsAt: "2026-11-16T00:00:00Z",
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
  });
  const override = meeting({
    id: "firing-range",
    recurrenceId: String(Date.UTC(2026, 10, 17)),
    thisAndFuture: true,
    start: { kind: "date", value: "20261117" },
    end: { kind: "date", value: "20261118" },
    title: "Changed kiln check",
  });
  const world = eventWorld(series);
  world.put("calendar_event", override.id, override);
  const press = vi.fn(async () => ({ key: "delete" }));
  world.port.press = press;
  mountFrame(`#/cal/week/2026-11-18/e/firing@${at}`, world, NONE, { words: calmail });
  await screen.findByRole("dialog", { name: override.title });
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  const menu = within(screen.getByRole("dialog", { name: /^Delete / }));
  fireEvent.click(menu.getByRole("menuitem", { name: new RegExp(label) }));
  await act(async () => {});
  expect(press).toHaveBeenCalledTimes(1);
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_delete",
      eventId: series.id,
      scope: { kind, at },
    }),
  );
});

it("keeps Shift-Up on the date of a midnight event", async () => {
  const record = meeting({
    start: { kind: "zoned", zone: ZURICH, value: "20261116T000000" },
    end: { kind: "zoned", zone: ZURICH, value: "20261116T010000" },
  });
  const { world } = open(record);
  const press = vi.fn(async () => ({ key: "move" }));
  world.port.press = press;
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  const close = card.getByRole("button", { name: "Close" });
  fireEvent.keyDown(close, { key: "ArrowUp", shiftKey: true });
  await act(async () => {});
  expect(press).not.toHaveBeenCalled();
  fireEvent.keyDown(close, { key: "ArrowLeft", shiftKey: true });
  await act(async () => {});
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      change: {
        start: { ...record.start, value: "20261115T000000" },
        end: { ...record.end, value: "20261115T010000" },
      },
    }),
  );
});

it.each([
  ["All events", "record"],
  ["This and following", "following"],
])("confirms off-screen guests affected by %s", async (label, kind) => {
  const at = Date.UTC(2026, 10, 17);
  const record = meeting({
    start: { kind: "date", value: "20261116" },
    end: { kind: "date", value: "20261117" },
    startsAt: "2026-11-16T00:00:00Z",
    repeat: { rules: ["FREQ=DAILY;COUNT=120"], added: [], excluded: [] },
    deleteMembers: [
      { at: null, range: false, organizer: null, guests: [] },
      {
        at: Date.UTC(2026, 11, 21),
        range: false,
        organizer: organizer.address,
        guests: [{ address: guest.address, name: guest.name }],
      },
    ],
  });
  const world = openWithMailboxes(
    record,
    async () => [mailbox(organizer.address)],
    `#/cal/week/2026-11-17/e/firing@${at}`,
  );
  const press = vi.fn(async () => ({ key: "delete" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Cancel event", exact: true }));
  const choices = within(screen.getByRole("dialog", { name: /^Delete / }));
  fireEvent.click(choices.getByRole("menuitem", { name: new RegExp(label) }));
  expect(press).not.toHaveBeenCalled();
  const confirmation = within(screen.getByRole("dialog", { name: /Morgan Glass/ }));
  fireEvent.click(confirmation.getByRole("button", { name: "Send cancellation" }));
  await act(async () => {});
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_delete",
      scope: kind === "record" ? { kind } : { kind, at: String(at) },
      audience: { organizer: organizer.address, guests: [guest.address] },
    }),
  );
});

it.each(["google", "microsoft", "caldav"] as const)(
  "withholds Delete on an unproven %s series",
  async (provider) => {
    const at = Date.UTC(2026, 10, 17);
    const record = meeting({
      start: { kind: "date", value: "20261116" },
      end: { kind: "date", value: "20261117" },
      startsAt: "2026-11-16T00:00:00Z",
      repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
    });
    delete record.deleteScopes;
    const world = eventWorld(record);
    world.put("calendar_connection", "conn-1", connectionRecord({ provider }));
    const press = vi.fn(async () => ({ key: "delete" }));
    world.port.press = press;
    mountFrame(`#/cal/week/2026-11-17/e/firing@${at}`, world, NONE, { words: calmail });
    const card = within(await screen.findByRole("dialog", { name: record.title }));
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    fireEvent.keyDown(card.getByRole("button", { name: "Close" }), { key: "Delete" });
    expect(press).not.toHaveBeenCalled();
  },
);

it("offers Undo for a personal delete before sending it", async () => {
  const record = meeting();
  const { world } = open(record);
  const press = vi.fn(async () => ({ key: "delete" }));
  const undo = vi.fn(async () => true);
  const holdDelete = vi.fn(async () => ({
    key: "held",
    deadline: Date.now() + 4000,
    remainingMs: () => 4000,
    undo,
  }));
  world.port.press = press;
  world.port.holdDelete = holdDelete;
  await screen.findByRole("dialog", { name: record.title });
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  const control = await screen.findByRole("button", { name: "Undo" });
  expect(control.closest(".oh-report")?.textContent).toContain("Event deleted");
  expect(holdDelete).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "calendar_event_delete", eventId: record.id }),
    8000,
  );
  expect(press).not.toHaveBeenCalled();
  fireEvent.click(control);
  await act(async () => {});
  expect(undo).toHaveBeenCalledTimes(1);
  expect(press).not.toHaveBeenCalled();
});

it("places the desktop Delete control in the shared event action panel", async () => {
  const record = meeting();
  open(record);
  const card = await screen.findByRole("dialog", { name: record.title });
  const actions = within(screen.getByRole("toolbar", { name: "Event actions" }));
  expect(actions.getByRole("button", { name: "Delete" })).toBeTruthy();
  expect(within(card).queryByRole("button", { name: "Delete" })).toBeNull();
});

it.each(["Edit", "Delete"])(
  "keeps the event zone for the last day in the %s series question",
  async (action) => {
    const at = Date.UTC(2026, 10, 15, 23, 30);
    const until = new Date(Date.UTC(2026, 10, 18, 23, 30))
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(".000", "");
    const record = meeting({
      start: { kind: "zoned", value: ["20261116", "003000"].join("T"), zone: ZURICH },
      end: { kind: "zoned", value: ["20261116", "013000"].join("T"), zone: ZURICH },
      startsAt: new Date(at).toISOString(),
      endsAt: new Date(at + 3_600_000).toISOString(),
      repeat: { rules: [`FREQ=DAILY;UNTIL=${until}`], added: [], excluded: [] },
    });
    mountFrame(`#/cal/week/2026-11-16/e/firing@${at}`, eventWorld(record), NONE, { words: calmail });
    const lastDay = await screen.findByText(/Daily, until .*19/);
    const description = lastDay.textContent!;
    fireEvent.click(screen.getByRole("button", { name: action }));
    if (action === "Edit") {
      const form = within(screen.getByRole("dialog", { name: "Edit event" }));
      fireEvent.change(form.getByRole("textbox", { name: "Event title" }), {
        target: { value: "New firing" },
      });
      fireEvent.click(form.getByRole("button", { name: "Save" }));
    }
    const prompt = within(
      await screen.findByRole("dialog", { name: /^(Change New firing|Delete Kiln check)$/ }),
    );
    expect(prompt.getByText(description)).toBeTruthy();
  },
);

it("names the series and its repeat in the Delete scope prompt", async () => {
  const at = Date.UTC(2026, 10, 17);
  const record = meeting({
    start: { kind: "date", value: "20261116" },
    end: { kind: "date", value: "20261117" },
    startsAt: "2026-11-16T00:00:00Z",
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
  });
  mountFrame(`#/cal/week/2026-11-17/e/firing@${at}`, eventWorld(record), NONE, { words: calmail });
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  const prompt = within(screen.getByRole("dialog", { name: "Delete Kiln check" }));
  expect(prompt.getByText("Daily, 4 times")).toBeTruthy();
  for (const label of ["Only this event", "This and following", "All events"]) {
    expect(prompt.getByRole("menuitem", { name: new RegExp(label) })).toBeTruthy();
  }
});

it("says, before This and following, that a day moved across the pressed one is lost and its first date comes back", async () => {
  const day = (d: number) => Date.UTC(2026, 10, d, 8);
  const master = meeting({ repeat: { rules: ["FREQ=DAILY;COUNT=7"], added: [], excluded: [] } });
  const moved = meeting({
    id: "firing-moved",
    recurrenceId: String(day(21)),
    title: "Kiln check, moved",
    start: { kind: "zoned", value: "20261117T140000", zone: ZURICH },
    end: { kind: "zoned", value: "20261117T150000", zone: ZURICH },
    startsAt: new Date(Date.UTC(2026, 10, 17, 13)).toISOString(),
  });
  const world = eventWorld(master);
  world.put("calendar_event", moved.id, moved);
  mountFrame(`#/cal/week/2026-11-16/e/firing@${day(19)}`, world, NONE, { words: calmail });
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const edit = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(edit.getByRole("textbox", { name: "Event title" }), { target: { value: "Glaze check" } });
  fireEvent.click(edit.getByRole("button", { name: "Save" }));
  const question = await screen.findByRole("dialog", { name: /Glaze check/ });
  expect(question.textContent).toContain(
    "This and following loses the change to an event moved across this date: it shows again on its first date, unchanged",
  );
});

it("withholds only the single-date deletion at a range override's anchor", async () => {
  const at = Date.UTC(2026, 10, 17);
  const master = meeting({
    start: { kind: "date", value: "20261116" },
    end: { kind: "date", value: "20261117" },
    startsAt: "2026-11-16T00:00:00Z",
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
    deleteMembers: [
      { at: null, range: false, organizer: null, guests: [] },
      { at, range: true, organizer: null, guests: [] },
    ],
  });
  const override = meeting({
    id: "firing-range",
    recurrenceId: String(at),
    thisAndFuture: true,
    start: { kind: "date", value: "20261117" },
    end: { kind: "date", value: "20261118" },
    title: "Changed kiln check",
  });
  const world = eventWorld(master);
  world.put("calendar_event", override.id, override);
  const press = vi.fn(async () => ({ key: "delete" }));
  world.port.press = press;
  mountFrame(`#/cal/week/2026-11-17/e/firing@${at}`, world, NONE, { words: calmail });
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  const menu = within(screen.getByRole("dialog", { name: "Delete Changed kiln check" }));
  expect(menu.queryByRole("menuitem", { name: /Only this event/ })).toBeNull();
  fireEvent.keyDown(menu.getByRole("menuitem", { name: /All events/ }), { key: "1" });
  expect(press).not.toHaveBeenCalled();
  expect(menu.getByRole("menuitem", { name: /This and following/ })).toBeTruthy();
  expect(menu.getByRole("menuitem", { name: /All events/ })).toBeTruthy();
});

it("previews and saves the same start when dragging an overnight continuation", async () => {
  const record = meeting({
    start: { kind: "zoned", zone: ZURICH, value: "20261116T220000" },
    end: { kind: "zoned", zone: ZURICH, value: "20261117T020000" },
  });
  const world = eventWorld(record);
  const press = vi.fn(async () => ({ key: "overnight" }));
  world.port.press = press;
  mountFrame("#/cal/week/2026-11-16", world, NONE);
  const tuesday = screen.getByRole("group", { name: /Tue/ });
  const wednesday = screen.getByRole("group", { name: /Wed/ });
  const chip = await within(tuesday).findByRole("button", { name: /^Kiln check/ });
  const bounds = () => ({ top: 0, height: 1440 }) as DOMRect;
  for (const day of [tuesday, wednesday]) {
    vi.spyOn(day, "getBoundingClientRect").mockImplementation(bounds);
    vi.spyOn(day, "clientHeight", "get").mockReturnValue(1440);
  }
  vi.spyOn(chip, "offsetHeight", "get").mockReturnValue(118);
  const priorHit = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => wednesday });
  const pointer = (type: string, x: number, y: number) =>
    fireEvent(
      chip,
      Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }), {
        pointerId: 1,
        pointerType: "mouse",
      }),
    );
  try {
    pointer("pointerdown", 100, 30);
    pointer("pointermove", 220, 90);
    expect(within(tuesday).getByText("23:00")).toBeTruthy();
    expect(within(wednesday).queryByText("23:00")).toBeNull();
    expect(press).not.toHaveBeenCalled();
    pointer("pointerup", 220, 90);
    await act(async () => {});
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_update",
        eventId: record.id,
        change: {
          start: { ...record.start, value: "20261117T230000" },
          end: { ...record.end, value: "20261118T030000" },
        },
      }),
    );
  } finally {
    if (priorHit) Object.defineProperty(document, "elementFromPoint", priorHit);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});

it.each([
  ["en", 16, "FREQ=MONTHLY;BYMONTHDAY=16", "Every month on the 16th"],
  ["en", 16, "FREQ=MONTHLY", "Every month on the 16th"],
  ["en", 16, "FREQ=MONTHLY;BYDAY=3MO", "Every month on the third Monday"],
  ["de", 16, "FREQ=MONTHLY;BYMONTHDAY=16", "Jeden Monat am 16."],
  ["de", 27, "FREQ=MONTHLY;BYDAY=-1FR", "Jeden Monat am letzten Freitag"],
  ["en", 27, "FREQ=YEARLY;BYMONTH=11;BYDAY=-1FR", "Every year on the last Friday of November"],
  ["en", 10, "FREQ=MONTHLY;INTERVAL=3;BYDAY=TU;BYSETPOS=2", "Every 3 months on the second Tuesday"],
  ["de", 10, "FREQ=MONTHLY;INTERVAL=3;BYDAY=TU;BYSETPOS=2", "Alle 3 Monate am zweiten Dienstag"],
  ["en", 16, "FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=16", "Every 2 months on the 16th"],
] as const)("describes a supported %s repeat in the deletion prompt", async (locale, day, rule, words) => {
  const at = Date.UTC(2026, 10, day);
  const start = `202611${day}`;
  const record = meeting({
    start: { kind: "date", value: start },
    end: { kind: "date", value: `202611${day + 1}` },
    startsAt: new Date(at).toISOString(),
    repeat: { rules: [rule], added: [], excluded: [] },
  });
  mountFrame(`#/cal/week/2026-11-${day}/e/firing@${at}`, eventWorld(record), NONE, {
    locale,
    words: { ...calmail, ...(locale === "de" && calendarDe) },
  });
  fireEvent.click(await screen.findByRole("button", { name: locale === "de" ? "Löschen" : "Delete" }));
  const menu = within(
    screen.getByRole("dialog", {
      name: locale === "de" ? "Kiln check löschen" : "Delete Kiln check",
    }),
  );
  expect(menu.getByText(words)).toBeTruthy();
  expect(menu.getAllByRole("menuitem")).toHaveLength(3);
});

it("reports a late Calendar refusal in the frame while mail is open", async () => {
  const world = eventWorld(meeting());
  let refuse: Parameters<NonNullable<CalendarPort["subscribeLateRefusals"]>>[0] = () => {};
  world.port.subscribeLateRefusals = (report) => {
    refuse = report;
    return () => {
      refuse = () => {};
    };
  };
  mountFrame("#/ohbox", world, NONE, { words: calmail });
  await act(async () => refuse("calendar_read_only"));
  const reports = screen
    .getAllByRole("status")
    .filter((status) => status.textContent?.includes("You can only view this calendar"));
  expect(reports).toHaveLength(1);
  expect(reports[0]?.querySelector(".oh-nowrap > .oh-dot")).not.toBeNull();
});

const lateRefusalText = [
  "You can only view this calendar",
  "Too many changes are waiting. Try again in a moment",
] as const;

function hearPeerRefusals(world: ReturnType<typeof eventWorld>) {
  let report: Parameters<NonNullable<CalendarPort["subscribeLateRefusals"]>>[0] = () => {};
  let retire: () => void = () => {};
  world.port.subscribeLateRefusals = (listen, clear) => {
    report = listen;
    retire = clear ?? (() => {});
    return () => {
      report = () => {};
    };
  };
  return {
    receive() {
      report("calendar_read_only");
      report("calendar_writes_full");
    },
    retire: () => retire(),
  };
}

function fakeCalendarTimers() {
  vi.useRealTimers();
  vi.useFakeTimers({ now: new Date("2026-11-16T08:00:00Z") });
}

const standingReports = () => screen.queryAllByRole("status").map((node) => node.textContent ?? "");

it("reports both Calendar refusals delivered together while mail is open", async () => {
  fakeCalendarTimers();
  const world = eventWorld(meeting());
  const { receive } = hearPeerRefusals(world);
  mountFrame("#/ohbox", world, NONE, { words: calmail });
  await act(async () => receive());
  expect(standingReports().some((line) => line.includes(lateRefusalText[0]))).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(2600));
  expect(standingReports().some((line) => line.includes(lateRefusalText[1]))).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(2600));
  expect(standingReports().some((line) => lateRefusalText.some((text) => line.includes(text)))).toBe(false);
});

it("keeps both late Calendar refusals behind an active Undo", async () => {
  fakeCalendarTimers();
  const world = eventWorld(meeting());
  const { receive } = hearPeerRefusals(world);
  const undo = vi.fn(async () => true);
  world.port.holdDelete = async () => ({
    key: "held",
    deadline: Date.now() + 8000,
    remainingMs: () => 8000,
    undo,
  });
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: calmail });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete" })));
  await act(async () => receive());
  expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  expect(standingReports().some((line) => lateRefusalText.some((text) => line.includes(text)))).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(8000));
  expect(standingReports().some((line) => line.includes(lateRefusalText[0]))).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(2600));
  expect(standingReports().some((line) => line.includes(lateRefusalText[1]))).toBe(true);
});

it("drops the standing and waiting Calendar refusals when their session retires", async () => {
  fakeCalendarTimers();
  const world = eventWorld(meeting());
  const { receive, retire } = hearPeerRefusals(world);
  mountFrame("#/ohbox", world, NONE, { words: calmail });
  await act(async () => receive());
  expect(standingReports().some((line) => line.includes(lateRefusalText[0]))).toBe(true);
  await act(async () => retire());
  await act(async () => vi.advanceTimersByTimeAsync(5200));
  expect(standingReports().some((line) => lateRefusalText.some((text) => line.includes(text)))).toBe(false);
});

it("stops offering Calendar Undo at the deadline after a delayed commit", async () => {
  fakeCalendarTimers();
  const world = eventWorld(meeting());
  const deadline = Date.now() + 8000;
  const undo = vi.fn(async () => true);
  world.port.holdDelete = async () => {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    return { key: "held", deadline, remainingMs: () => Math.max(0, deadline - Date.now()), undo };
  };
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: calmail });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete" })));
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(3999));
  expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(undo).not.toHaveBeenCalled();
});

it("says too late if Calendar Undo is pressed after the deadline before the timer runs", async () => {
  fakeCalendarTimers();
  const world = eventWorld(meeting());
  const deadline = Date.now() + 4000;
  const undo = vi.fn(async () => true);
  world.port.holdDelete = async () => ({
    key: "held",
    deadline,
    remainingMs: () => Math.max(0, deadline - Date.now()),
    undo,
  });
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: calmail });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete" })));
  const control = screen.getByRole("button", { name: "Undo" });

  vi.setSystemTime(deadline);
  await act(async () => fireEvent.click(control));
  expect(undo).not.toHaveBeenCalled();
  expect(standingReports()).toContain("Too late to undo");
});

it("offers Save only after a change and recovers a cancelled edit without writing", async () => {
  const { world } = open(meeting());
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const edit = within(screen.getByRole("dialog", { name: "Edit event" }));
  const save = edit.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(save.disabled).toBe(true);
  const title = edit.getByRole("textbox", { name: "Event title" });
  fireEvent.change(title, { target: { value: "Glaze check" } });
  expect(save.disabled).toBe(false);
  fireEvent.keyDown(title, { key: "Escape" });
  expect(screen.getByRole("dialog", { name: "Kiln check" })).toBeTruthy();
  expect(screen.getByText("Discarded")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByDisplayValue("Glaze check")).toBeTruthy();
  expect(press).not.toHaveBeenCalled();
});

it("changes the first and last day independently from the keyboard", async () => {
  const record = meeting({
    start: { kind: "date", value: "20261116" },
    end: { kind: "date", value: "20261119" },
  });
  for (const [edge, key, start, end] of [
    ["start", "ArrowRight", "20261117", "20261119"],
    ["end", "ArrowRight", "20261116", "20261120"],
  ] as const) {
    const { world } = open(record);
    const press = vi.fn(async () => ({ key: "resize" }));
    world.port.press = press;
    const card = within(await screen.findByRole("dialog", { name: record.title }));
    fireEvent.keyDown(card.getByRole("button", { name: "Close" }), {
      key,
      shiftKey: true,
      altKey: true,
      ctrlKey: edge === "start",
    });
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_update",
        change: { start: { kind: "date", value: start }, end: { kind: "date", value: end } },
      }),
    );
    cleanup();
  }
});

it("discards a dirty edit when leaving its card and lets Undo reopen it", async () => {
  const { world } = open(meeting());
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const edit = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(edit.getByRole("textbox", { name: "Event title" }), { target: { value: "Glaze check" } });
  fireEvent.click(edit.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog", { name: "Edit event" })).toBeNull();
  expect(screen.getByText("Discarded")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByDisplayValue("Glaze check")).toBeTruthy();
  expect(press).not.toHaveBeenCalled();
});

async function editTitle(value: string) {
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const editor = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(editor.getByRole("textbox", { name: "Event title" }), { target: { value } });
  return editor;
}

it("restores an earlier edit after reopening and keeps the newer words recoverable", async () => {
  const { world } = open(meeting());
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  fireEvent.click((await editTitle("First version")).getByRole("button", { name: "Cancel" }));
  await editTitle("Second version");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByDisplayValue("First version")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByDisplayValue("Second version")).toBeTruthy();
  expect(press).not.toHaveBeenCalled();
});

it("keeps each discarded edit recoverable in newest-first order", async () => {
  const { world } = open(meeting());
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  for (const title of ["First version", "Second version"]) {
    fireEvent.click((await editTitle(title)).getByRole("button", { name: "Cancel" }));
  }
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByDisplayValue("Second version")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByDisplayValue("First version")).toBeTruthy();
  expect(press).not.toHaveBeenCalled();
});

it("brings back a discarded edit after Undo for another calendar action", async () => {
  const record = meeting();
  const { world } = open(record);
  const undoDelete = vi.fn(async () => true);
  world.port.holdDelete = async () => ({
    key: "held",
    deadline: Date.now() + 8000,
    remainingMs: () => 8000,
    undo: undoDelete,
  });
  fireEvent.click((await editTitle("Before removing")).getByRole("button", { name: "Cancel" }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete" })));
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(undoDelete).toHaveBeenCalledTimes(1);
  await screen.findByText("Discarded");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByDisplayValue("Before removing")).toBeTruthy();
});

it("leaves a padded stored title untouched on Enter and when saving another field", async () => {
  const { world } = open(meeting({ title: "Kiln check  " }));
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const editor = within(screen.getByRole("dialog", { name: "Edit event" }));
  const save = editor.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(save.disabled).toBe(true);
  fireEvent.keyDown(editor.getByRole("textbox", { name: "Event title" }), { key: "Enter" });
  expect(press).not.toHaveBeenCalled();

  fireEvent.change(editor.getByRole("combobox", { name: "Place" }), { target: { value: "Studio" } });
  fireEvent.click(save);
  expect(press.mock.calls).toEqual([[expect.objectContaining({ change: { place: "Studio" } })]]);
  await act(async () => {});
});

it.each(["week", "day"])("resizes a timed event's end by dragging in %s", async (view) => {
  const world = eventWorld(
    meeting({
      start: { kind: "zoned", value: "20261116T110000", zone: ZURICH },
      end: { kind: "zoned", value: "20261116T130000", zone: ZURICH },
    }),
  );
  const press = vi.fn(async () => ({ key: "resize" }));
  world.port.press = press;
  mountFrame(`#/cal/${view}/2026-11-16`, world, NONE, { words: calmail });
  const chip = (view === "day" ? dayGrid() : screen).getByRole("button", { name: /^Kiln check/ });
  const handle = within(chip).getByTitle("Resize end");
  const column = chip.parentElement!;
  vi.spyOn(column, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ width: 120, height: 1440 }));
  const prior = Object.getOwnPropertyDescriptor(document, "elementsFromPoint");
  Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [column] });
  const pointer = (target: EventTarget, type: string, y: number) =>
    fireEvent(target, Object.assign(new MouseEvent(type, { bubbles: true, clientY: y }), { pointerId: 1 }));
  try {
    pointer(handle, "pointerdown", 780);
    pointer(document, "pointermove", 840);
    pointer(document, "pointerup", 840);
    await vi.waitFor(() =>
      expect(press).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "calendar_event_update",
          change: {
            start: { kind: "zoned", value: "20261116T110000", zone: ZURICH },
            end: { kind: "zoned", value: "20261116T140000", zone: ZURICH },
          },
        }),
      ),
    );
  } finally {
    if (prior) Object.defineProperty(document, "elementsFromPoint", prior);
    else Reflect.deleteProperty(document, "elementsFromPoint");
  }
});

it("resizes the focused event with the keyboard and gives read-only events no handles", async () => {
  const world = eventWorld(meeting());
  const press = vi.fn(async () => ({ key: "resize" }));
  world.port.press = press;
  mountFrame("#/cal/week/2026-11-16", world, NONE, { words: calmail });
  const chip = screen.getByRole("button", { name: /^Kiln check/ });
  chip.focus();
  fireEvent.keyDown(chip, { key: "ArrowDown", altKey: true, shiftKey: true });
  await vi.waitFor(() =>
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        change: { start: { kind: "zoned", value: "20261116T091500", zone: ZURICH }, end: meeting().end },
      }),
    ),
  );
  act(() => world.put("calendar", "cal-1", calendarRecord({ access: "reader" })));
  expect(within(chip).queryByTitle("Resize end")).toBeNull();
  fireEvent.keyDown(chip, { key: "ArrowDown", altKey: true });
  expect(press).toHaveBeenCalledTimes(1);
});

it("saves the time zone and Show as choices through the event editor", async () => {
  const { world } = open(meeting());
  const press = vi.fn(async () => ({ key: "change" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const edit = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.click(edit.getByRole("button", { name: "Show as" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Free" }));
  fireEvent.click(edit.getByRole("button", { name: "Time zone" }));
  const zones = within(screen.getByRole("dialog", { name: "Time zone" }));
  fireEvent.change(zones.getByRole("textbox", { name: "Find a time zone" }), { target: { value: "London" } });
  fireEvent.click(zones.getByRole("menuitemradio", { name: "Europe/London" }));
  fireEvent.click(edit.getByRole("button", { name: "Save" }));
  await vi.waitFor(() =>
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        change: {
          start: { kind: "zoned", value: "20261116T090000", zone: "Europe/London" },
          end: { kind: "zoned", value: "20261116T100000", zone: "Europe/London" },
          busy: false,
        },
      }),
    ),
  );
});

it("never reduces a timed event to zero and can undo an accepted resize", async () => {
  const record = meeting({ end: { kind: "zoned", value: "20261116T091500", zone: ZURICH } });
  const world = eventWorld(record);
  world.port.verdict = () => ({ kind: "taken" });
  const updatedAt = "2026-11-17T08:00:00.000Z";
  const press = vi.fn<CalendarPort["press"]>(async (act) => {
    if (act.kind === "calendar_event_update") {
      world.put("calendar_event", record.id, { ...record, ...act.change, updatedAt });
    }
    return { key: "resize" };
  });
  world.port.press = press;
  mountFrame("#/cal/week/2026-11-16", world, NONE, { words: calmail });
  const chip = screen.getByRole("button", { name: /^Kiln check/ });
  chip.focus();
  fireEvent.keyDown(chip, { key: "ArrowUp", altKey: true });
  expect(press).not.toHaveBeenCalled();
  fireEvent.keyDown(chip, { key: "ArrowDown", altKey: true });
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await vi.waitFor(() =>
    expect(press).toHaveBeenLastCalledWith(
      expect.objectContaining({
        base: updatedAt,
        change: { start: record.start, end: record.end },
      }),
    ),
  );
});

it("stays unchanged after returning the editor to the original time zone", async () => {
  open(meeting());
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const edit = within(screen.getByRole("dialog", { name: "Edit event" }));
  for (const [typed, zone] of [
    ["London", "Europe/London"],
    ["Zurich", ZURICH],
  ]) {
    fireEvent.click(edit.getByRole("button", { name: "Time zone" }));
    const picker = within(screen.getByRole("dialog", { name: "Time zone" }));
    fireEvent.change(picker.getByRole("textbox", { name: "Find a time zone" }), { target: { value: typed } });
    fireEvent.click(picker.getByRole("menuitemradio", { name: zone }));
  }
  expect(edit.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
});

it("Alt+Down extends an end in the second repeated hour by fifteen minutes", async () => {
  vi.setSystemTime(new Date("2026-10-25T09:00:00Z"));
  const start = { kind: "instant", value: "20261024T233000Z" } as const;
  const end = { kind: "instant", value: "20261025T011500Z" } as const;
  const world = eventWorld(meeting({ start, end }));
  const press = vi.fn(async () => ({ key: "resize" }));
  world.port.press = press;
  mountFrame("#/cal/week/2026-10-25", world, NONE, { words: calmail });
  const chip = screen.getByRole("button", { name: /^Kiln check/ });
  chip.focus();
  fireEvent.keyDown(chip, { key: "ArrowDown", altKey: true });
  await vi.waitFor(() =>
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        change: { start, end: { ...end, value: "20261025T013000Z" } },
      }),
    ),
  );
});

it("explains a skipped time when editing a spring clock-change event", async () => {
  vi.setSystemTime(new Date("2026-03-29T09:00:00Z"));
  const world = eventWorld(
    meeting({
      start: { kind: "zoned", value: "20260329T013000", zone: ZURICH },
      end: { kind: "zoned", value: "20260329T033000", zone: ZURICH },
    }),
  );
  const press = vi.fn(async () => ({ key: "change" }));
  world.port.press = press;
  mountFrame("#/cal/week/2026-03-29/e/firing", world, NONE, { words: calmail });
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(form.getByRole("textbox", { name: "End time" }), { target: { value: "02:30" } });
  expect(form.getByText(/clock change skips/i)).toBeTruthy();
  expect(form.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
  expect(press).not.toHaveBeenCalled();
});

it("opens an invitee picker, shows reminders and offers the editor's lower actions", async () => {
  open(meeting({ alarms: [{ minutesBefore: 15, method: "notice" }] }));
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  expect(form.getByRole("button", { name: "Alert" })).toBeTruthy();
  fireEvent.click(form.getByRole("button", { name: "Invitees" }));
  expect(screen.getByRole("dialog", { name: "Add invitees" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Duplicate" })).toBeTruthy();
});

it("invites a new guest directly from the editor and saves the chosen alerts", async () => {
  const { world } = open(meeting({ alarms: [{ minutesBefore: 15, method: "notice" }] }));
  const press = vi.fn(async () => ({ key: "change" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.click(form.getByRole("button", { name: "and another" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "30 minutes before" }));
  fireEvent.click(form.getByRole("button", { name: "Invitees" }));
  const picker = within(screen.getByRole("dialog", { name: "Add invitees" }));
  fireEvent.change(picker.getByRole("textbox", { name: "Name or address" }), {
    target: { value: "Sam <sam@example.test>" },
  });
  fireEvent.click(picker.getByRole("menuitem", { name: /^Sam/ }));
  expect(press).not.toHaveBeenCalled();
  expect(form.getByText("Sam will receive an invitation.")).toBeTruthy();
  fireEvent.click(form.getByRole("button", { name: "Send invitation" }));
  expect(screen.queryByRole("dialog", { name: "Invite Sam" })).toBeNull();
  await vi.waitFor(() => expect(press).toHaveBeenCalledTimes(1));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      change: { alarms: [15, 30], invitees: [expect.objectContaining({ name: "Sam", role: "required" })] },
      audience: { organizer: null, guests: [] },
    }),
  );
});

const occurrenceCopies = [
  ["menu", "whole-day"],
  ["editor", "whole-day"],
  ["menu", "timed"],
  ["editor", "timed"],
] as const;

it.each(occurrenceCopies)(
  "duplicates a later occurrence from the %s into an unsent %s draft",
  async (source, kind) => {
    const timed = kind === "timed";
    const zoned = (value: string) => ({ kind: "zoned" as const, value, zone: ZURICH });
    const record = meeting({
      start: timed ? zoned("20261020T093000") : { kind: "date", value: "20261116" },
      end: timed ? zoned("20261020T103000") : { kind: "date", value: "20261117" },
      startsAt: timed ? "2026-10-20T07:30:00Z" : "2026-11-16T00:00:00Z",
      personalSeries: true,
      repeat: { rules: ["FREQ=WEEKLY;COUNT=4"], added: [], excluded: [] },
      alarms: [{ method: "notice", minutesBefore: 15 }],
    });
    const w = eventWorld(record);
    w.put("calendar_connection", "conn-1", connectionRecord({ provider: "caldav" }));
    Object.assign(w.engine.store, {
      get: (kind: string, id: string) =>
        w.engine.store.entries<{ id: string }>(kind).find(({ entity }) => entity.id === id)?.entity,
    });
    const press = vi.fn(async () => ({ key: "create" }));
    w.port.press = press;
    mountFrame(timed ? "#/cal/week/2026-11-10" : "#/cal/week/2026-11-30", w, NONE);
    const chip = screen.getByRole("button", {
      name: timed ? /^Kiln check, 09:30 to 10:30/ : /Kiln check, all day/,
    });
    if (source === "menu") {
      fireEvent.contextMenu(chip);
      fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    } else {
      fireEvent.click(chip);
      fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
      fireEvent.click(
        within(screen.getByRole("toolbar", { name: "Event actions" })).getByRole("button", {
          name: "Duplicate",
        }),
      );
    }
    const draft = within(await screen.findByRole("dialog", { name: "New event" }));
    expect(draft.getByRole("button", { name: "Event date" }).textContent).toContain(
      timed ? "10 Nov" : "30 Nov",
    );
    if (timed) {
      expect(draft.getByLabelText("Start time")).toHaveProperty("value", "09:30");
      expect(draft.getByLabelText("End time")).toHaveProperty("value", "10:30");
    }
    expect(draft.getByDisplayValue("Kiln check")).toBeTruthy();
    expect(draft.getByDisplayValue("Workshop")).toBeTruthy();
    expect(draft.getByText(timed ? "15 minutes before" : "The day before at 23:45")).toBeTruthy();
    expect(press).not.toHaveBeenCalled();
    fireEvent.click(draft.getByRole("button", { name: "Add" }));
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({
          start: timed ? zoned("20261110T093000") : { kind: "date", value: "20261130" },
          end: timed ? zoned("20261110T103000") : { kind: "date", value: "20261201" },
          invitees: [],
          repeat: null,
          alarms: [15],
        }),
      }),
    );
    await act(async () => {});
  },
);

it("duplicates into an unsent draft from the editor actions", async () => {
  open(meeting());
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.click(
    within(screen.getByRole("toolbar", { name: "Event actions" })).getByRole("button", { name: "Duplicate" }),
  );
  const draft = within(await screen.findByRole("dialog", { name: "New event" }));
  expect(draft.getByDisplayValue("Kiln check")).toBeTruthy();
  expect(draft.getByDisplayValue("09:00")).toBeTruthy();
});

it.each([
  { kind: "Google", provider: "google", serverHost: null },
  { kind: "iCloud", provider: "caldav", serverHost: "caldav.icloud.com" },
  { kind: "CalDAV", provider: "caldav", serverHost: "dav.studio.test" },
] as const)(
  "$kind lets the invitee propose a new time and holds only a mail proposal for Undo",
  async ({ provider, serverHost }) => {
    const record = meeting({ organizer, invitees: [guest], myAnswer: "accepted" });
    const world = openWithMailboxes(record, async () => [mailbox(guest.address)]);
    act(() => world.put("calendar_connection", "conn-1", connectionRecord({ provider, serverHost })));
    const hold = vi.fn(async () => ({
      key: "proposal",
      deadline: 1000,
      remainingMs: () => 1000,
      undo: async () => true,
    }));
    world.port.holdProposal = hold;
    const write = vi.fn(async () => ({ key: "event-write" }));
    world.port.press = write;

    fireEvent.click(await screen.findByRole("button", { name: "Propose a new time" }));
    expect(await screen.findByRole("toolbar", { name: "Propose this time?" })).toBeTruthy();
    expect(hold).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Propose", exact: true }));
    await act(async () => {});
    expect(hold).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_propose",
        recordId: record.id,
        base: record.updatedAt,
        occurrence: "",
        start: { ...record.start, value: "20261116T100000" },
        end: { ...record.end, value: "20261116T110000" },
      }),
      expect.any(Number),
    );
    expect(write).not.toHaveBeenCalled();
    expect(world.port.events().map(({ record }) => record.start)).toEqual([record.start]);
  },
);

const proposedTimes = {
  start: { kind: "instant", value: "20261116T130000Z" },
  end: { kind: "instant", value: "20261116T140000Z" },
} as const;

function proposalLetter() {
  const fields: Partial<EngineMessage> & Pick<MessageDTO, "invitation"> = {
    from: { address: guest.address, name: guest.name },
    invitation: {
      method: "COUNTER",
      uid: "firing",
      recurrenceId: "",
      sequence: 0,
      start: proposedTimes.start.value,
      startsAt: "2026-11-16T13:00:00Z",
      organizer: organizer.address,
      invitedAddress: null,
      answer: null,
      answeredAt: null,
      proposal: { ...proposedTimes, attendee: guest.address },
    },
  };
  return letter("proposal-letter", fields);
}

it.each([
  { method: "REQUEST", at: "2026-11-16T10:30:00Z", said: "Now 11:30", spoken: /^Kiln check.*, Now 11:30$/ },
  { method: "CANCEL", at: null, said: "Cancelled by the organizer", spoken: /^Kiln check.*, cancelled$/ },
] as const)(
  "says on the event itself what a later $method says of it",
  async ({ method, at, said, spoken }) => {
    const later = letter("later", {
      from: { address: organizer.address, name: organizer.name },
      invitation: {
        ...proposalLetter().invitation!,
        method,
        sequence: 1,
        start: at,
        startsAt: at,
        invitedAddress: guest.address,
        proposal: undefined,
      },
    });
    const record = meeting({ organizer, invitees: [guest], myAnswer: "accepted" });
    openWithMailboxes(record, async () => [mailbox(guest.address)], "#/cal/week/2026-11-16", [later]);
    const chip = await screen.findByRole("button", { name: spoken });
    expect(chip.dataset.state).toBe(method === "CANCEL" ? "off" : undefined);
    expect(chip.textContent).toContain(said);
    fireEvent.click(chip);
    const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(card.getByText(said)).toBeTruthy();
  },
);

it("shows the newest two invitation letters and opens the rest on demand", async () => {
  const invitation = proposalLetter().invitation;
  const letters = [1, 4, 2, 3].map((day) =>
    letter(`notice-${day}`, {
      subject: `Workshop notice ${day}`,
      sortAt: new Date(Date.UTC(2026, 10, day, 12)).toISOString(),
      invitation,
    }),
  );
  const record = meeting({ organizer, invitees: [guest], myAnswer: "none" });
  openWithMailboxes(record, async () => [mailbox(guest.address)], undefined, letters);
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  expect(
    card.getAllByRole("button", { name: /^Workshop notice/ }).map((button) => button.textContent),
  ).toEqual(["Workshop notice 4", "Workshop notice 3"]);
  fireEvent.click(card.getByText("2 more", { exact: true }));
  expect(
    card.getAllByRole("button", { name: /^Workshop notice/ }).map((button) => button.textContent),
  ).toEqual(["Workshop notice 4", "Workshop notice 3", "Workshop notice 2", "Workshop notice 1"]);
});

it("lets the organizer accept a proposal through the guest-update question", async () => {
  const world = openWithMailboxes(
    meeting({ organizer, invitees: [guest] }),
    async () => [mailbox(organizer.address)],
    undefined,
    [proposalLetter()],
  );
  const write = vi.fn(async () => ({ key: "calendar-update" }));
  world.port.press = write;
  world.port.verdict = () => ({ kind: "taken", write: null });
  expect(await screen.findByText(/Morgan proposes/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Accept / }));
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send update", exact: true }));
  await act(async () => {});
  expect(write).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_update",
      eventId: "firing",
      scope: { kind: "record" },
      change: proposedTimes,
      audience: { organizer: organizer.address, guests: [guest.address] },
    }),
  );
});

it("lets the organizer keep the current time through a mail reply alone", async () => {
  const world = openWithMailboxes(
    meeting({ organizer, invitees: [guest] }),
    async () => [mailbox(organizer.address)],
    undefined,
    [proposalLetter()],
  );
  const write = vi.fn(async () => ({ key: "calendar-write" }));
  const hold = vi.fn(async () => ({
    key: "keep",
    deadline: 1000,
    remainingMs: () => 1000,
    undo: async () => true,
  }));
  world.port.press = write;
  world.port.holdProposal = hold;
  fireEvent.click(await screen.findByRole("button", { name: /^Keep / }));
  expect(hold).not.toHaveBeenCalled();
  const question = screen.getByRole("toolbar", { name: /Tell Morgan Glass the time stays/ });
  fireEvent.click(within(question).getByRole("button", { name: "Confirm" }));
  await act(async () => {});
  expect(hold).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_proposal_keep",
      recordId: "firing",
      occurrence: "",
      messageId: "proposal-letter",
    }),
    expect.any(Number),
  );
  expect(write).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /^Keep / })).toBeNull();
});

it.each(["move", "resize"] as const)(
  "opens a time proposal when an invitee uses %s on the grid",
  async (gesture) => {
    const record = meeting({ organizer, invitees: [guest], myAnswer: "accepted" });
    const world = openWithMailboxes(record, async () => [mailbox(guest.address)], "#/cal/week/2026-11-16");
    const mail = vi.fn(async () => ({
      key: "proposal",
      deadline: 1000,
      remainingMs: () => 1000,
      undo: async () => true,
    }));
    const write = vi.fn(async () => ({ key: "event-write" }));
    world.port.holdProposal = mail;
    world.port.press = write;
    await act(async () => {});
    const chip = screen.getByRole("button", { name: /^Kiln check/ });
    const column = chip.parentElement!;
    vi.spyOn(column, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ width: 120, height: 1440 }));
    const prior = Object.getOwnPropertyDescriptor(document, "elementsFromPoint");
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [column] });
    const pointer = (target: EventTarget, type: string, y: number) =>
      fireEvent(target, Object.assign(new MouseEvent(type, { bubbles: true, clientY: y }), { pointerId: 1 }));
    try {
      const target = gesture === "resize" ? within(chip).getByTitle("Resize end") : chip;
      pointer(target, "pointerdown", 540);
      pointer(document, "pointermove", 600);
      pointer(document, "pointerup", 600);
      expect(await screen.findByRole("toolbar", { name: "Propose this time?" })).toBeTruthy();
      expect(mail).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Propose", exact: true }));
      await act(async () => {});
      expect(mail).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "calendar_event_propose",
          start: { ...record.start, value: gesture === "resize" ? "20261116T090000" : "20261116T100000" },
          end: { ...record.end, value: "20261116T110000" },
        }),
        expect.any(Number),
      );
      expect(write).not.toHaveBeenCalled();
    } finally {
      if (prior) Object.defineProperty(document, "elementsFromPoint", prior);
      else Reflect.deleteProperty(document, "elementsFromPoint");
    }
  },
);

it("calls an organizer's deletion with guests Cancel event and asks before sending it", async () => {
  const world = openWithMailboxes(meeting({ organizer, invitees: [guest] }), async () => [
    mailbox(organizer.address),
  ]);
  const write = vi.fn(async () => ({ key: "cancel-event" }));
  world.port.press = write;
  world.port.verdict = () => ({ kind: "taken", write: null });
  fireEvent.click(await screen.findByRole("button", { name: "Cancel event", exact: true }));
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send cancellation" }));
  expect(write).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_delete",
      audience: { organizer: organizer.address, guests: [guest.address] },
    }),
  );
});

it("calls a whole series with guests on a changed occurrence Cancel event", async () => {
  const at = Date.UTC(2026, 10, 17);
  const record = meeting({
    organizer,
    start: { kind: "date", value: "20261116" },
    end: { kind: "date", value: "20261117" },
    startsAt: "2026-11-16T00:00:00Z",
    repeat: { rules: ["FREQ=DAILY;COUNT=120"], added: [], excluded: [] },
    deleteScopes: ["record"],
    deleteMembers: [
      { at: null, range: false, organizer: organizer.address, guests: [] },
      { at: Date.UTC(2026, 11, 21), range: false, organizer: organizer.address, guests: [guest] },
    ],
  });
  const world = openWithMailboxes(
    record,
    async () => [mailbox(organizer.address)],
    `#/cal/week/2026-11-17/e/firing@${at}`,
  );
  const press = vi.fn(async () => ({ key: "series-cancellation" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Cancel event", exact: true }));
  const scope = within(screen.getByRole("dialog", { name: /^Delete / }));
  fireEvent.click(scope.getByRole("menuitem", { name: /All events/ }));
  expect(press).not.toHaveBeenCalled();
  const question = within(screen.getByRole("dialog", { name: /Morgan Glass/ }));
  fireEvent.click(question.getByRole("button", { name: "Send cancellation" }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_delete",
      scope: { kind: "record" },
      audience: { organizer: organizer.address, guests: [guest.address] },
    }),
  );
});

describe.each(["day", "week", "month", "agenda"])("the %s event menu", (view) => {
  it.each(["invitation", "repeating invitation", "own event", "shared event", "read-only event"] as const)(
    "offers the eligible actions for a %s",
    async (kind) => {
      const invited = kind === "invitation" || kind === "repeating invitation";
      const isWriter = kind === "shared event";
      const readOnly = kind === "read-only event";
      const record = meeting({
        start: { kind: "zoned", value: "20261117T090000", zone: ZURICH },
        end: { kind: "zoned", value: "20261117T100000", zone: ZURICH },
        startsAt: "2026-11-17T08:00:00.000Z",
        endsAt: kind === "repeating invitation" ? "2026-11-20T09:00:00.000Z" : "2026-11-17T09:00:00.000Z",
        callLink: "https://call.example.test/workshop",
        ...(invited
          ? { organizer, invitees: [guest], myAnswer: "accepted", hideAttendee: guest.address }
          : {}),
        ...(kind === "repeating invitation"
          ? { repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] } }
          : {}),
      });
      const world = openWithMailboxes(
        record,
        async () => [mailbox(guest.address)],
        `#/cal/${view}/2026-11-17`,
        [proposalLetter()],
      );
      await act(async () => {
        world.put(
          "calendar",
          "cal-1",
          calendarRecord({ access: readOnly ? "reader" : isWriter ? "writer" : "owner" }),
        );
        world.port.holdProposal = vi.fn();
        world.port.holdDelete = vi.fn();
      });
      const [event] = await screen.findAllByRole("button", { name: /Kiln check/ });
      fireEvent.contextMenu(event!);
      const menu = within(await screen.findByRole("menu", { name: "Event actions" }));
      expect(menu.getByRole("menuitem", { name: "Open event" })).toBeTruthy();
      expect(menu.getByRole("menuitem", { name: "Join" })).toBeTruthy();
      if (invited) {
        expect(menu.getByRole("menuitemradio", { name: "Yes" }).getAttribute("aria-checked")).toBe("true");
        expect(menu.getByRole("menuitemradio", { name: "No" })).toBeTruthy();
        expect(menu.getByRole("menuitemradio", { name: "Maybe" })).toBeTruthy();
        expect(menu.getByRole("menuitem", { name: "Propose a new time" })).toBeTruthy();
        expect(menu.getByRole("menuitem", { name: "Open the letter" })).toBeTruthy();
        expect(menu.getByRole("menuitem", { name: "Remove from calendar" })).toBeTruthy();
        expect(menu.queryByRole("menuitem", { name: "Edit" })).toBeNull();
      } else {
        expect(menu.queryByRole("menuitemradio", { name: "Yes" })).toBeNull();
        expect(!!menu.queryByRole("menuitem", { name: "Edit" })).toBe(!readOnly);
        expect(!!menu.queryByRole("menuitem", { name: "Delete" })).toBe(!readOnly);
      }
    },
  );
});

it("offers scoped answers and marks the current response in the context menu of a repeating invitation", async () => {
  const record = meeting({
    organizer,
    invitees: [guest],
    myAnswer: "accepted",
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
  });
  const world = openWithMailboxes(record, async () => [mailbox(guest.address)], "#/cal/day/2026-11-16");
  const press = vi.fn(async () => ({ key: "answer" }));
  world.port.press = press;
  const event = await dayGrid().findByRole("button", { name: /^Kiln check/ });
  fireEvent.contextMenu(event, { clientX: 240, clientY: 300 });
  expect((await screen.findByRole("menuitemradio", { name: "Yes" })).getAttribute("aria-checked")).toBe(
    "true",
  );
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Maybe" }));
  expect(press).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("menuitem", { name: /All events/ }));
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_answer",
      eventId: record.id,
      scope: { kind: "record" },
      answer: "tentative",
    }),
  );
});

it("opens the composer for the guests of an event", async () => {
  openWithMailboxes(meeting({ organizer, invitees: [guest] }), async () => [mailbox(organizer.address)]);
  fireEvent.click(await screen.findByRole("button", { name: "Write to invitees" }));
  expect(await screen.findByText("the place that writes")).toBeTruthy();
});

it("offers the organizer's mail action in More for a read-only event", async () => {
  const world = openWithMailboxes(meeting({ organizer, invitees: [guest] }), async () => [
    mailbox(guest.address),
  ]);
  act(() => world.put("calendar", "cal-1", calendarRecord({ access: "reader" })));
  const toolbar = within(await screen.findByRole("toolbar", { name: "Event actions" }));
  fireEvent.click(await toolbar.findByRole("button", { name: "More" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Email organizer" }));
  expect(await screen.findByText("the place that writes")).toBeTruthy();
});

it("keeps the same free stretches in Day after hiding a busy invitation", () => {
  const busy = meeting({
    organizer,
    invitees: [guest],
    hideAttendee: guest.address,
    myAnswer: "accepted",
    start: { kind: "zoned", value: "20261116T120000", zone: ZURICH },
    end: { kind: "zoned", value: "20261116T130000", zone: ZURICH },
  });
  const world = eventWorld(busy);
  for (const [id, start, end] of [
    ["early", "090000", "100000"],
    ["late", "150000", "160000"],
  ]) {
    world.put(
      "calendar_event",
      id!,
      meeting({
        id,
        uid: id,
        title: id,
        start: { kind: "zoned", value: `20261116T${start}`, zone: ZURICH },
        end: { kind: "zoned", value: `20261116T${end}`, zone: ZURICH },
      }),
    );
  }
  mountFrame("#/cal/day/2026-11-16", world, NONE, { words: dayEn });
  expect(screen.getAllByText("2 h free")).toHaveLength(2);
  expect(dayGrid().getByRole("button", { name: /^Kiln check/ })).toBeTruthy();
  act(() => world.put("calendar_event", busy.id, { ...busy, hiddenOccurrences: [""] }));
  expect(screen.queryByRole("button", { name: /^Kiln check/ })).toBeNull();
  expect(screen.getAllByText("2 h free")).toHaveLength(2);
  expect(screen.queryByText("5 h free")).toBeNull();
});

it("keeps a moved invitation letter from showing a series hidden in ohcal", async () => {
  const occurrence = String(Date.UTC(2026, 10, 16, 8));
  const master = meeting({
    organizer,
    invitees: [guest],
    hideAttendee: guest.address,
    myAnswer: "accepted",
    repeat: { rules: ["FREQ=DAILY;COUNT=3"], added: [], excluded: [] },
  });
  const moved = {
    ...master,
    id: "moved",
    repeat: null,
    recurrenceId: occurrence,
    start: { kind: "instant", value: "20261116T110000Z" } as const,
    end: { kind: "instant", value: "20261116T120000Z" } as const,
  };
  const invitation = letter("moved-letter", {
    from: organizer,
    invitation: {
      method: "REQUEST",
      uid: master.uid,
      calendarEventId: moved.id,
      recurrenceId: occurrence,
      organizer: organizer.address,
      invitedAddress: guest.address,
      sequence: 0,
      start: moved.start.value,
      startsAt: "2026-11-16T11:00:00Z",
      answer: "accepted",
      answeredAt: UPDATED,
    },
  });
  const conflict = meeting({
    id: "conflict",
    uid: "conflict",
    title: "Other appointment",
    organizer,
    invitees: [guest],
    hideAttendee: guest.address,
    myAnswer: "accepted",
    start: moved.start,
    end: moved.end,
  });
  const world = eventWorld(master);
  world.put("calendar_event", conflict.id, conflict);
  world.put("calendar_event", moved.id, moved);
  mountReader({
    letters: [invitation],
    open: invitation.id,
    parts: {
      invitation: () => (
        <InvitationLetterCard
          message={invitation}
          invitation={invitation.invitation!}
          title={moved.title}
          start={moved.start}
          end={moved.end}
          when={null}
          place={null}
          from={null}
          repeat={null}
          copyable={false}
          reply={vi.fn()}
        />
      ),
    },
    host: {
      engine: Object.assign(fakeMail([invitation]).engine, { store: world.engine.store }),
      calendar,
      products: "both",
      wires: { calendar: world.port },
    },
    words: { ...readerWords.en, ...calendarWords.en, ...calmail, ...invitationsEn, ...readerInvitationEn },
  });
  const show = () => screen.queryByRole("button", { name: /Show in calendar/ });
  expect(await screen.findByRole("button", { name: /Show in calendar/ })).toBeTruthy();
  expect(screen.getByText(/Other appointment/)).toBeTruthy();
  act(() => world.put("calendar_event", conflict.id, { ...conflict, hiddenOccurrences: [""] }));
  expect(screen.getByText("Busy")).toBeTruthy();
  expect(screen.queryByText(/Other appointment/)).toBeNull();
  act(() => world.put("calendar_event", master.id, { ...master, hiddenOccurrences: [""] }));
  expect(show()).toBeNull();
  act(() => world.put("calendar_event", moved.id, null));
  expect(show()).toBeNull();
});

describe("an invitation's card in its letter", () => {
  const asked = (id: string, sequence: number) =>
    letter(id, {
      from: organizer,
      invitation: {
        method: "REQUEST",
        uid: "stand",
        calendarEventId: "stand-copy",
        recurrenceId: "",
        organizer: organizer.address,
        invitedAddress: guest.address,
        sequence,
        start: "20261116T110000Z",
        startsAt: "2026-11-16T11:00:00Z",
        answer: null,
        answeredAt: null,
      },
    });
  const mountCard = (
    letters: ReturnType<typeof letter>[],
    over: Partial<Parameters<typeof InvitationLetterCard>[0]> = {},
  ) => {
    const world = eventWorld(meeting());
    const [first] = letters;
    const card = (
      <InvitationLetterCard
        message={first!}
        invitation={first!.invitation!}
        title="Stand"
        start={utc("20261116T110000Z")}
        end={utc("20261116T120000Z")}
        when={null}
        place={null}
        from={null}
        repeat={null}
        copyable
        reply={vi.fn()}
        {...over}
      />
    );
    mountReader({
      letters,
      open: first!.id,
      parts: {
        invitation: () => card,
      },
      host: {
        engine: Object.assign(fakeMail(letters).engine, { store: world.engine.store }),
        calendar,
        products: "both",
        wires: { calendar: world.port },
      },
      words: { ...readerWords.en, ...calendarWords.en, ...calmail, ...invitationsEn, ...readerInvitationEn },
    });
  };
  const yes = () => screen.queryByRole("button", { name: "Yes" });

  it("offers no answer once a newer invitation is here, and leads to it", async () => {
    mountCard([asked("old", 0), asked("new", 1)]);
    expect(await screen.findByText(/The organizer has changed this event since/)).toBeTruthy();
    expect(screen.getByText("Changed")).toBeTruthy();
    expect(yes()).toBeNull();
    expect(screen.getByRole("button", { name: "Open the newer invitation" })).toBeTruthy();
  });

  it.each([
    ["invitation_replaced", /The organizer has changed this event since/],
    ["invitation_cancelled", /^Cancelled$/],
  ] as const)(
    "says what the server says of %s, and not that the reply may have left",
    async (code, words) => {
      const reply = vi.fn(async () => {
        throw Object.assign(new Error(code), { status: 409, code });
      });
      mountCard([asked("old", 0)], { reply });
      fireEvent.click(await screen.findByRole("button", { name: "Yes" }));
      expect(await screen.findByText(words)).toBeTruthy();
      expect(yes()).toBeNull();
      expect(screen.queryByText(/Check Sent/)).toBeNull();
    },
  );

  it("says that the event repeats before it is answered", async () => {
    mountCard([asked("old", 0)], { repeat: "FREQ=WEEKLY;COUNT=10" });
    expect(await screen.findByText(/Every week on Monday, 10 times/)).toBeTruthy();
  });

  it.each([true, false])(
    "waits for the invitation's file before it says what is missing (pending %s)",
    async (pending) => {
      mountCard([asked("old", 0)], { end: null, filePending: pending });
      await screen.findByRole("button", { name: "Yes" });
      expect(screen.queryByText(/event details needed to save/) === null).toBe(pending);
    },
  );
});

it("hides an active invitation from the Day menu and offers Undo", async () => {
  const record = meeting({ organizer, invitees: [guest], myAnswer: "accepted", hideAttendee: guest.address });
  const world = openWithMailboxes(record, async () => [mailbox(guest.address)], "#/cal/day/2026-11-16");
  const undo = vi.fn(async () => true);
  const hold = vi.fn(async () => ({
    key: "held",
    deadline: Date.now() + 4000,
    remainingMs: () => 4000,
    undo,
  }));
  world.port.holdDelete = hold;
  const press = vi.fn();
  world.port.press = press;
  fireEvent.contextMenu(dayGrid().getByRole("button", { name: /^Kiln check/ }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove from calendar" }));
  const question = within(screen.getByRole("dialog", { name: "Remove from calendar" }));
  expect(
    within(question.getByRole("menuitem", { name: "Hide in ohcal" })).getByText(
      "The event is hidden in ohcal and your answer stays the same",
    ),
  ).toBeTruthy();
  expect(
    within(question.getByRole("menuitem", { name: "Decline and notify organizer" })).getByText(
      "The organizer is told you are not coming",
    ),
  ).toBeTruthy();
  fireEvent.click(question.getByRole("menuitem", { name: "Hide in ohcal" }));
  expect(hold).toHaveBeenCalledWith(
    {
      kind: "calendar_event_delete",
      eventId: record.id,
      base: record.updatedAt,
      scope: { kind: "record" },
      localOnly: true,
      hide: true,
      copy: { calendarId: record.calendarId, attendee: guest.address },
    },
    expect.any(Number),
  );
  const undoButton = await screen.findByRole("button", { name: "Undo" });
  expect(undoButton.closest(".oh-report")?.textContent).toContain("Event hidden");
  fireEvent.click(undoButton);
  expect(undo).toHaveBeenCalledOnce();
  expect(press).not.toHaveBeenCalled();
});

it.each(["Only this event", "All events"] as const)(
  "holds Hide for %s from the Day event menu",
  async (label) => {
    const record = meeting({
      organizer,
      invitees: [guest],
      myAnswer: "accepted",
      hideAttendee: guest.address,
      repeat: { rules: ["FREQ=DAILY;COUNT=3"], added: [], excluded: [] },
    });
    const world = openWithMailboxes(record, async () => [mailbox(guest.address)], "#/cal/day/2026-11-16");
    const hold = vi.fn(async () => ({
      key: "held",
      deadline: Date.now() + 4000,
      remainingMs: () => 4000,
      undo: async () => true,
    }));
    world.port.holdDelete = hold;
    fireEvent.contextMenu(dayGrid().getByRole("button", { name: /^Kiln check/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove from calendar" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide in ohcal" }));
    fireEvent.click(screen.getByRole("menuitem", { name: label }));
    expect(hold).toHaveBeenCalledOnce();
    expect(hold).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_delete",
        eventId: record.id,
        copy: { calendarId: record.calendarId, attendee: guest.address },
        scope:
          label === "All events"
            ? { kind: "record" }
            : { kind: "occurrence", at: String(Date.UTC(2026, 10, 16, 8)) },
      }),
      expect.any(Number),
    );
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(undo.closest(".oh-report")?.textContent).toContain("Event hidden");
  },
);

it("offers removal after a decline is confirmed by the calendar mirror", async () => {
  const record = meeting({ organizer, invitees: [guest], myAnswer: "accepted", hideAttendee: guest.address });
  const world = openWithMailboxes(record, async () => [mailbox(guest.address)]);
  const press = vi.fn(async () => ({ key: "decline" }));
  world.port.press = press;
  const toolbar = within(await screen.findByRole("toolbar", { name: "Event actions" }));
  fireEvent.click(await toolbar.findByRole("button", { name: "More" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove from calendar" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Decline and notify organizer" }));
  expect(press).toHaveBeenCalledWith({
    kind: "calendar_event_answer",
    eventId: record.id,
    base: record.updatedAt,
    scope: { kind: "record" },
    answer: "declined",
    copy: { calendarId: record.calendarId, attendee: guest.address },
  });
  expect(screen.queryByText("Remove declined event")).toBeNull();
  act(() => world.put("calendar_event", record.id, { ...record, myAnswer: "declined" }));
  fireEvent.click(await toolbar.findByRole("button", { name: "More" }));
  expect(await screen.findByRole("menuitem", { name: "Remove declined event" })).toBeTruthy();
});

it("removes a declined invitation without sending another reply", async () => {
  const record = meeting({ organizer, invitees: [guest], myAnswer: "declined" });
  const world = openWithMailboxes(record, async () => [mailbox(guest.address)]);
  const press = vi.fn(async () => ({ key: "removed" }));
  world.port.press = press;
  const toolbar = within(await screen.findByRole("toolbar", { name: "Event actions" }));
  fireEvent.click(await toolbar.findByRole("button", { name: "More" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove declined event" }));
  await waitFor(() =>
    expect(press).toHaveBeenCalledWith({
      kind: "calendar_event_delete",
      eventId: record.id,
      base: record.updatedAt,
      scope: { kind: "record" },
      localOnly: true,
    }),
  );
});

it("chooses a recurring invitation’s scope before changing an earlier answer", async () => {
  const at = Date.UTC(2026, 10, 17, 9);
  const record = meeting({
    organizer,
    invitees: [guest],
    myAnswer: "accepted",
    start: { kind: "instant", value: "20261117T090000Z" },
    end: { kind: "instant", value: "20261117T100000Z" },
    startsAt: "2026-11-17T09:00:00Z",
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
  });
  const world = openWithMailboxes(
    record,
    async () => [mailbox(guest.address)],
    `#/cal/week/2026-11-17/e/firing@${at}`,
  );
  const press = vi.fn(async () => ({ key: "answer" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Maybe" }));
  expect(press).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Only this event" }));
  await waitFor(() =>
    expect(press).toHaveBeenCalledWith({
      kind: "calendar_event_answer",
      eventId: record.id,
      base: record.updatedAt,
      scope: { kind: "occurrence", at: String(at) },
      answer: "tentative",
    }),
  );
});

describe("an invitation already answered", () => {
  const at = Date.UTC(2026, 10, 17, 9);
  const daily = (over: Partial<CalendarEventRecord> = {}) =>
    meeting({
      organizer,
      invitees: [guest],
      myAnswer: "accepted",
      start: { kind: "instant", value: "20261117T090000Z" },
      end: { kind: "instant", value: "20261117T100000Z" },
      startsAt: "2026-11-17T09:00:00Z",
      repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
      ...over,
    });
  /** An answer to the first day alone, as the device's selector hands it: on that day, not on the series. */
  const dayAnswer = (
    state: "pending" | "refused",
    refusal: "version_stale" | "answer_unconfirmed" = "version_stale",
    replyUnconfirmed = false,
  ) =>
    state === "pending"
      ? {
          at: String(at),
          answer: "accepted" as const,
          waiting: "provider" as const,
          refusal: null,
          refusedWriteId: null,
          ...(replyUnconfirmed && { replyUnconfirmed: true as const }),
        }
      : {
          at: String(at),
          answer: refusal === "answer_unconfirmed" ? ("tentative" as const) : null,
          waiting: null,
          refusal,
          refusedWriteId: "w-day",
        };
  const openDay = (record: CalendarEventRecord, answer?: DayAnswer, day = at) => {
    const world = openWithMailboxes(
      record,
      async () => [mailbox(guest.address)],
      `#/cal/week/2026-11-17/e/firing@${day}`,
    );
    const events = world.port.events;
    world.port.events = () =>
      events().map((event) => ({
        ...event,
        ...(event.record.id === record.id && answer && { answers: [answer] }),
      }));
    act(() => world.put("calendar_event", record.id, record));
    return world;
  };

  it("shows the answer given, in the switch and in words, and asks a change as a change", async () => {
    const world = openDay(daily());
    const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(card.getByText("you said yes")).toBeTruthy();
    expect(card.queryByText("to answer")).toBeNull();
    expect((await screen.findByRole("button", { name: "Yes" })).getAttribute("aria-pressed")).toBe("true");
    world.port.press = vi.fn(async () => ({ key: "answer" }));
    fireEvent.click(screen.getByRole("button", { name: "Maybe" }));
    const scope = (await screen.findByRole("menuitem", { name: "Only this event" })).closest(
      "[role=menu],[role=dialog]",
    );
    expect(scope?.textContent).toContain("Change your answer to Maybe");
  });

  it.each(["Yes", "Maybe"])("offers a single answer of %s on a changed occurrence", async (answer) => {
    const series = daily({ myAnswer: "none" });
    const world = openDay(series, dayAnswer("refused"));
    const changed = meeting({
      id: "changed-day",
      recurrenceId: String(at),
      repeat: null,
      organizer,
      invitees: [guest],
      myAnswer: "none",
      occurrenceAt: new Date(at).toISOString(),
      startsAt: new Date(at + 3_600_000).toISOString(),
      endsAt: new Date(at + 7_200_000).toISOString(),
    });
    act(() => world.put("calendar_event", changed.id, changed));
    expect(
      await screen.findByText("The event could not be answered as shown. Review it and answer again."),
    ).toBeTruthy();
    const press = vi.fn(async () => ({ key: "answer" }));
    world.port.press = press;
    fireEvent.click(await screen.findByRole("button", { name: answer }));
    const thisEvent = await screen.findByRole("menuitem", { name: "Only this event" });
    expect(thisEvent).toBeTruthy();
    expect(await screen.findByRole("menuitem", { name: "All events" })).toBeTruthy();
    fireEvent.click(thisEvent);
    await waitFor(() =>
      expect(press).toHaveBeenCalledWith({
        kind: "calendar_event_answer",
        eventId: changed.id,
        base: `${changed.updatedAt}/${series.updatedAt}`,
        scope: { kind: "occurrence", at: String(at) },
        answer: answer === "Yes" ? "accepted" : "tentative",
      }),
    );
  });

  it("lets a saved occurrence No become a No for the whole series", async () => {
    const series = daily({ myAnswer: "none" });
    const world = openDay(series);
    const occurrence = daily({
      id: "answered-day",
      recurrenceId: String(at),
      repeat: null,
      occurrenceAt: new Date(at).toISOString(),
      myAnswer: "declined",
    });
    act(() => world.put("calendar_event", occurrence.id, occurrence));
    const no = await screen.findByRole("button", { name: "No" });
    expect(no.getAttribute("aria-pressed")).toBe("true");
    const press = vi.fn(async () => ({ key: "series-reply" }));
    world.port.press = press;
    fireEvent.click(no);
    expect(screen.queryByRole("menuitem", { name: "Only this event" })).toBeNull();
    fireEvent.click(await screen.findByRole("menuitem", { name: "All events" }));
    expect(press).toHaveBeenCalledWith({
      kind: "calendar_event_answer",
      eventId: series.id,
      base: series.updatedAt,
      scope: { kind: "record" },
      answer: "declined",
    });
  });

  it("shows an answer to one day on that day while it waits, and the other days as the series stands", async () => {
    openDay(daily({ myAnswer: "none" }), dayAnswer("pending"));
    const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(card.getByText("you said yes to this one")).toBeTruthy();
    expect((await screen.findByRole("button", { name: "Yes" })).getAttribute("aria-pressed")).toBe("true");
    expect(card.getByText("Waiting")).toBeTruthy();
    cleanup();
    openDay(daily({ myAnswer: "none" }), dayAnswer("pending"), at + 86_400_000);
    const other = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(other.getByText("to answer")).toBeTruthy();
    expect(other.queryByText("Waiting")).toBeNull();
  });

  it("shows an unconfirmed answer while checking and offers no resend yet", async () => {
    const world = openDay(daily({ myAnswer: "none" }), dayAnswer("pending", "answer_unconfirmed", true));
    const press = vi.fn(async () => ({ key: "answer" }));
    world.port.press = press;
    const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(card.getByText("Reply unconfirmed")).toBeTruthy();
    expect((await screen.findByRole("button", { name: "Yes" })).getAttribute("aria-pressed")).toBe("true");
    expect(card.queryByText("Your reply may not have reached the organizer")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send reply again" })).toBeNull();
    expect(press).not.toHaveBeenCalled();
  });

  it("offers to resend an unconfirmed answer from that day's own event panel", async () => {
    const world = openDay(daily({ myAnswer: "none" }), dayAnswer("refused", "answer_unconfirmed"));
    const copy = daily({
      id: "invited-day",
      repeat: null,
      recurrenceId: String(at),
      occurrenceAt: new Date(at).toISOString(),
      myAnswer: "none",
    });
    act(() => world.put("calendar_event", copy.id, copy));
    const press = vi.fn(async () => ({ key: "answer" }));
    world.port.press = press;
    const card = within(await screen.findByRole("dialog", { name: copy.title }));
    expect(card.getByText("Reply unconfirmed")).toBeTruthy();
    expect((await screen.findByRole("button", { name: "Maybe" })).getAttribute("aria-pressed")).toBe("true");
    expect(card.getByText("Your reply may not have reached the organizer")).toBeTruthy();
    const resend = within(screen.getByRole("toolbar", { name: "Event actions" })).getByRole("button", {
      name: "Send reply again",
    });
    expect(press).not.toHaveBeenCalled();
    fireEvent.click(resend);
    expect(press).toHaveBeenCalledTimes(1);
    expect(press).toHaveBeenCalledWith({ kind: "calendar_write_retry", writeId: "w-day", resendReply: true });
  });

  it("keeps an unconfirmed No visible in the German phone event even when declined events are hidden", async () => {
    const record = meeting({ organizer, invitees: [guest], myAnswer: "declined" });
    const world = eventWorld(record);
    world.put("calendar_connection", "conn-1", connectionRecord({ provider: "microsoft" }));
    const events = world.port.events;
    world.port.events = () =>
      events().map((event) => ({ ...event, refusal: "answer_unconfirmed", refusedWriteId: "w-no" }));
    const press = vi.fn(async () => ({ key: "answer" }));
    world.port.press = press;
    mountReader({
      letters: [],
      open: null,
      lang: "de",
      size: "phone",
      host: {
        engine: Object.assign(fakeMail([]).engine, { store: world.engine.store }),
        calendar,
        products: "both",
        wires: { calendar: world.port },
        mailboxes: async () => [mailbox(guest.address)],
        address: fakeAddress("#/cal/week/2026-11-16/e/firing"),
      },
      words: { ...readerWords.de, ...calendarWords.de, ...calendarDe, ...eventDe, ...invitationsDe },
      wrapper: ({ children }) => (
        <WithMailState>
          <CalendarDeviceContext.Provider
            value={{ settings: { ...CALENDAR_DEVICE_START, showDeclined: false }, change: () => false }}
          >
            {children}
          </CalendarDeviceContext.Provider>
        </WithMailState>
      ),
    });
    const card = within(await screen.findByRole("dialog", { name: record.title }));
    expect((await card.findByRole("button", { name: "Nein" })).getAttribute("aria-pressed")).toBe("true");
    expect(card.getByText("Antwort unbestätigt")).toBeTruthy();
    expect(
      card.getByText("Deine Antwort ist möglicherweise nicht bei der einladenden Person angekommen"),
    ).toBeTruthy();
    expect(press).not.toHaveBeenCalled();
    fireEvent.click(card.getByRole("button", { name: "Antwort erneut senden" }));
    expect(press).toHaveBeenCalledTimes(1);
    expect(press).toHaveBeenCalledWith({ kind: "calendar_write_retry", writeId: "w-no", resendReply: true });
  });

  it("takes a refused answer to one day back on that day alone", async () => {
    openDay(daily({ myAnswer: "none" }), dayAnswer("refused"));
    const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(card.getByText("to answer")).toBeTruthy();
    expect((await screen.findByRole("button", { name: "Yes" })).getAttribute("aria-pressed")).toBe("false");
    expect(
      card.getByText("The event could not be answered as shown. Review it and answer again."),
    ).toBeTruthy();
    cleanup();
    openDay(daily({ myAnswer: "none" }), dayAnswer("refused"), at + 86_400_000);
    const other = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(
      other.queryByText("The event could not be answered as shown. Review it and answer again."),
    ).toBeNull();
  });

  it("explains a refused Yes on the invitation card in a sentence", async () => {
    const refusal = { ...dayAnswer("refused"), refusal: "version_unknown" as const };
    openDay(daily({ myAnswer: "none" }), refusal);
    const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(card.getByText("The calendar's copy could not be read, so nothing was sent.")).toBeTruthy();
  });

  it("explains that Google needs permission to save an occurrence answer", async () => {
    openDay(daily({ myAnswer: "none" }), { ...dayAnswer("refused"), refusal: "answer_scope_missing" });
    const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(
      card.getByText("Reconnect your calendar to give it permission to save invitation replies."),
    ).toBeTruthy();
    expect((await screen.findByRole("button", { name: "No" })).getAttribute("aria-pressed")).toBe("false");
  });

  it("shows an unverified Google occurrence reply without offering to send it again", async () => {
    const refusal = { ...dayAnswer("refused"), refusal: "answer_unverified" as const };
    openDay(daily({ myAnswer: "none" }), refusal);
    const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(card.getByText("Reply unconfirmed")).toBeTruthy();
    expect(
      card.getByText("The calendar accepted the request, but we could not verify your reply."),
    ).toBeTruthy();
    expect(card.queryByText("Not saved")).toBeNull();
    expect(card.queryByRole("button", { name: /send again|send reply again/i })).toBeNull();
    expect((await screen.findByRole("button", { name: "No" })).getAttribute("aria-pressed")).toBe("false");
  });

  it("asks the attendee to look again when the calendar cannot verify an answer", async () => {
    openDay(daily({ myAnswer: "none" }), dayAnswer("refused"));
    const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(
      card.getByText("The event could not be answered as shown. Review it and answer again."),
    ).toBeTruthy();
    expect(card.queryByText("This event changed after you answered. Answer again.")).toBeNull();
  });

  it.each(["confirmed", "cancelled"] as const)("shows a %s occurrence after a reply race", async (status) => {
    const series = daily({ myAnswer: "tentative" });
    const world = openDay(series, {
      ...dayAnswer("refused"),
      refusal: "answer_changed",
      answer: "none",
    });
    const day = meeting({
      id: "moved-day",
      uid: series.uid,
      recurrenceId: String(at),
      repeat: null,
      organizer,
      invitees: [guest],
      status,
      myAnswer: "accepted",
      occurrenceAt: new Date(at).toISOString(),
      startsAt: new Date(at + 3_600_000).toISOString(),
      endsAt: new Date(at + 7_200_000).toISOString(),
    });
    act(() => world.put("calendar_event", day.id, day));
    const card = within(await screen.findByRole("dialog", { name: day.title }));
    if (status === "cancelled") {
      expect(card.getByText("cancelled")).toBeTruthy();
      expect(card.queryByRole("button", { name: "Yes" })).toBeNull();
    } else {
      expect(card.getByText("This event changed after you answered. Answer again.")).toBeTruthy();
      expect(card.getByText("to answer")).toBeTruthy();
      const yes = await card.findByRole("button", { name: "Yes" });
      expect(yes.getAttribute("aria-pressed")).toBe("false");
      const press = vi.fn(async () => ({ key: "new-answer" }));
      world.port.press = press;
      fireEvent.click(yes);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Only this event" }));
      expect(press).toHaveBeenCalledWith(expect.objectContaining({ eventId: day.id, answer: "accepted" }));
    }
  });

  it("does not answer a single invitation revision that has not been shown", async () => {
    const record = meeting({ organizer, invitees: [guest], myAnswer: "none" });
    const world = openWithMailboxes(record, async () => [mailbox(guest.address)]);
    const yes = await screen.findByRole("button", { name: "Yes" });
    const press = vi.fn(async () => ({ key: "answer" }));
    world.port.press = press;
    const events = world.port.events;
    world.port.events = () =>
      events().map((item) => ({
        ...item,
        record: { ...item.record, updatedAt: new Date(Date.parse(record.updatedAt) + 10_000).toISOString() },
      }));
    fireEvent.click(yes);
    expect(await screen.findByText(/The event has changed/)).toBeTruthy();
    expect(press).not.toHaveBeenCalled();
  });
});

it("offers earlier real places by frequency then recency, with no web or call links", async () => {
  const record = meeting({ place: "Studio Hall" });
  const world = eventWorld(record);
  for (const [id, place, startsAt, callLink] of [
    ["old-hall", "Hill Hall", "2026-11-17T09:00:00Z", null],
    ["another-hall", "hill hall", "2026-11-19T09:00:00Z", null],
    ["new-hall", "Town Hall", "2026-11-20T09:00:00Z", null],
    ["third-hall", "Harbor Hall", "2026-11-18T09:00:00Z", null],
    ["less-recent", "Lake Hall", "2026-11-16T09:00:00Z", null],
    ["web", "https://meet.example.test/hall", "2026-11-20T09:00:00Z", null],
    ["same-call", "Hall call", "2026-11-20T09:00:00Z", "Hall call"],
  ] as const)
    world.put("calendar_event", id, meeting({ id, uid: id, place, startsAt, callLink }));
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE);
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  fireEvent.click(card.getByRole("button", { name: "Edit" }));
  const editor = within(await screen.findByRole("dialog", { name: "Edit event" }));
  const input = editor.getByLabelText("Place");
  fireEvent.change(input, { target: { value: "hall" } });
  const list = screen.getByRole("listbox", { name: "Place suggestions" });
  expect(
    within(list)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["hill hall", "Town Hall", "Harbor Hall"]);
});

it("keeps the upper panel of an invitation on neutral paper", async () => {
  const record = meeting({ organizer, invitees: [guest], myAnswer: "accepted" });
  openWithMailboxes(record, async () => [mailbox(guest.address)]);
  expect((await screen.findByRole("dialog", { name: record.title })).hasAttribute("data-neutral-head")).toBe(
    true,
  );
});

it("shows a pending portable move and withholds actions that would change the source", async () => {
  const row = meeting({
    writes: [
      {
        id: "pending-move",
        key: "move",
        part: null,
        state: "pending",
        reason: null,
        at: UPDATED,
        act: {
          kind: "calendar_event_move",
          eventId: "firing",
          toCalendarId: "elsewhere",
          base: UPDATED,
          copyThenRemove: true,
        },
      },
    ],
  });
  openWithMailboxes(row, async () => []);
  const read = within(await screen.findByRole("dialog", { name: row.title }));
  expect(read.getByText("Moving event")).toBeTruthy();
  expect(read.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete", exact: true })).toBeNull();
  expect(screen.queryByRole("button", { name: "Move to another calendar", exact: true })).toBeNull();
});

it("shows all guests, marks the organizer and groups confirmed answers", async () => {
  const record = meeting({
    organizer: guestOrganizer,
    invitees: [...gardenGuests, { ...gardenGuests[0]!, ...guestOrganizer }],
  });
  open(record);
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  const trigger = card.getByRole("button", { name: "Invitees" });
  expect(trigger.querySelectorAll("[data-answer]")).toHaveLength(5);
  expect(
    Array.from(trigger.querySelectorAll("[data-answer]"), (mark) => mark.getAttribute("data-answer")),
  ).toEqual(["accepted", "tentative", "none", "declined", "accepted"]);
  expect(trigger.textContent).toContain("4 yes · 4 maybe · 4 no answer · 3 no");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(card.queryByRole("region", { name: "Invitees" })).toBeNull();
  trigger.focus();
  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole("dialog", { name: "Invitees" })).toBeNull();
  const list = within(card.getByRole("region", { name: "Invitees" }));
  expect(list.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual([
    "yes5",
    "maybe4",
    "no answer4",
    "no3",
  ]);
  expect(list.getAllByRole("listitem")).toHaveLength(gardenGuests.length + 1);
  const labels = {
    accepted: "yes",
    tentative: "maybe",
    none: "no answer",
    declined: "no",
    delegated: "delegated",
  };
  for (const person of gardenGuests) {
    const row = list.getByText(person.name!).closest("li")!;
    expect(within(row).getByText(person.address)).toBeTruthy();
    expect(within(row).getByText(labels[person.answer], { exact: true })).toBeTruthy();
  }
  const organizer = list.getByText(guestOrganizer.name).closest("li")!;
  expect(within(organizer).getByText("Organizer")).toBeTruthy();
  expect(within(organizer).getByText(guestOrganizer.address)).toBeTruthy();
  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(card.queryByRole("region", { name: "Invitees" })).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("lists rooms and resources apart from the guests, out of the guests' counts, with a room's decline shown", async () => {
  const room = {
    name: "Kiln room",
    address: ["kiln-room", "rooms.example.invalid"].join("@"),
    role: "info",
    answer: "declined",
    resource: true,
  } as const;
  // Someone there for information alone is a person, listed with the guests.
  const listener = {
    name: "Lee Listener",
    address: ["lee", "example.invalid"].join("@"),
    role: "info",
    answer: "accepted",
  } as const;
  const record = meeting({ organizer: guestOrganizer, invitees: [guest, room, listener] });
  open(record);
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  const trigger = card.getByRole("button", { name: "Invitees" });
  expect(trigger.textContent).toContain("2 yes");
  expect(trigger.textContent).not.toContain("no");
  fireEvent.click(trigger);
  const list = within(card.getByRole("region", { name: "Invitees" }));
  expect(list.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual([
    "yes2",
    // The organizer, whose own answer the event does not carry.
    "no answer1",
    "Rooms and resources1",
  ]);
  const row = list.getByText(room.name).closest("li")!;
  expect(within(row).getByText("no", { exact: true })).toBeTruthy();
});

it("discloses the invitees and their organizer in German", async () => {
  const record = meeting({ organizer: guestOrganizer, invitees: gardenGuests });
  mountFrame("#/cal/week/2026-11-16/e/firing", eventWorld(record), NONE, {
    locale: "de",
    words: { ...calmail, ...calendarDe },
  });
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  fireEvent.click(card.getByRole("button", { name: "Eingeladene" }));
  const list = within(card.getByRole("region", { name: "Eingeladene" }));
  expect(list.getByRole("heading", { name: /keine Antwort/ })).toBeTruthy();
  expect(list.getByText("Organisation")).toBeTruthy();
});

it("shows each invited person's full address and counts only guests' replies", async () => {
  const host = { name: "Finch Hall", address: ["host", "example.com"].join("@") };
  const visitor = { ...guest, name: "Ivy Beck", address: ["ivy", "example.com"].join("@") };
  openWithMailboxes(
    meeting({ organizer: host, invitees: [visitor, { ...guest, ...host, answer: "none" }] }),
    async () => [mailbox(host.address)],
  );
  const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
  const trigger = card.getByRole("button", { name: "Invitees" });
  expect(card.queryByText(/no answer/)).toBeNull();
  fireEvent.click(trigger);
  const list = within(card.getByRole("region", { name: "Invitees" }));
  expect(list.getByText(visitor.address)).toBeTruthy();
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const chip = screen.getByRole("button", { name: /^Ivy Beck/ });
  expect(chip.textContent).toContain(visitor.address);
  expect(chip.textContent).toContain("yes");
});

it.each(["google", "microsoft", "caldav"] as const)(
  "refuses a Friday-only rule on a Tuesday master in the %s editor",
  async (provider) => {
    const record = meeting({
      start: { kind: "date", value: "20261117" },
      end: { kind: "date", value: "20261118" },
      startsAt: "2026-11-17T00:00:00Z",
      repeat: { rules: ["FREQ=WEEKLY;BYDAY=TU,FR"], added: [], excluded: [] },
    });
    const world = eventWorld(record);
    world.put(
      "calendar_connection",
      "conn-1",
      connectionRecord({ provider, repeatShapes: ["weekly/never"] }),
    );
    const press = vi.fn(async () => ({ key: "edit" }));
    world.port.press = press;
    mountFrame(`#/cal/week/2026-11-20/e/firing@${Date.UTC(2026, 10, 20)}`, world, NONE);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const form = within(screen.getByRole("dialog", { name: "Edit event" }));
    fireEvent.click(form.getByRole("button", { name: "Repeat" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Every week on Friday" }));
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /All events/ }));
    await act(async () => {});
    expect(form.getByText("This calendar cannot keep this repeat rule.")).toBeTruthy();
    expect(press).not.toHaveBeenCalled();
  },
);

it("changes only the ending in Custom on a read-back last-Friday rule", async () => {
  const record = meeting({
    start: { kind: "zoned", value: "20261127T090000", zone: ZURICH },
    end: { kind: "zoned", value: "20261127T100000", zone: ZURICH },
    startsAt: "2026-11-27T08:00:00Z",
    repeat: { rules: ["FREQ=MONTHLY;UNTIL=20270226;BYDAY=FR;BYSETPOS=-1"], added: [], excluded: [] },
  });
  const world = eventWorld(record);
  world.put(
    "calendar_connection",
    "conn-1",
    connectionRecord({
      provider: "microsoft",
      repeatShapes: ["monthly_last_weekday/until"],
    }),
  );
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  mountFrame(`#/cal/week/2026-11-27/e/firing@${Date.UTC(2026, 10, 27, 8)}`, world, NONE);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.click(form.getByRole("button", { name: "Repeat" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Custom…" }));
  const custom = within(screen.getByRole("dialog", { name: "Custom…" }));
  expect(custom.getByRole("group", { name: "Repeat" })).toBeTruthy();
  fireEvent.click(custom.getByRole("button", { name: "On date" }));
  pickDay(screen.getByRole("dialog", { name: "Custom…" }), "2027-04-30");
  const done = screen.getByRole<HTMLButtonElement>("button", { name: "Done" });
  expect(done.disabled).toBe(false);
  fireEvent.click(done);
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /All events/ }));
  await vi.waitFor(() =>
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        change: { repeat: expect.stringMatching(/BYDAY=-1FR;UNTIL=20270430T070000Z/) },
      }),
    ),
  );
});

it("shows the confirmed acceptance and no reply for an invitee being added", async () => {
  const newGuest = {
    ...guest,
    name: "Fern Pike",
    address: ["fern", "example.test"].join("@"),
    answer: "none" as const,
  };
  const record = meeting({ invitees: [guest] });
  const world = eventWorld(record);
  const base = world.port.events()[0]!;
  world.port.events = () => [
    {
      ...base,
      waiting: "provider",
      record: { ...record, invitees: [{ ...guest, answer: "none" }, newGuest] },
    },
  ];
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: calmail });
  const form = within(await screen.findByRole("dialog", { name: record.title }));
  const trigger = form.getByRole("button", { name: "Invitees" });
  expect(within(trigger).getByText("1 yes", { exact: true })).toBeTruthy();
  fireEvent.click(trigger);
  const list = within(form.getByRole("region", { name: "Invitees" }));
  const accepted = list.getByText(guest.name!).closest("li")!;
  expect(within(accepted).getByText("yes", { exact: true })).toBeTruthy();
  const pending = list.getByText(newGuest.name).closest("li")!;
  expect(within(pending).getByText("Pending", { exact: true })).toBeTruthy();
  expect(list.queryByText(/no answer/i)).toBeNull();
});

it("reopens the refused edit of a generated occurrence with the changed words and times", async () => {
  const at = String(Date.UTC(2026, 10, 17, 8));
  const record = meeting({
    startsAt: "2026-11-16T08:00:00Z",
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
  });
  const world = eventWorld(record);
  const watch = vi.fn();
  Object.assign(world.port, { watchEdit: watch });
  world.port.press = vi.fn(async () => ({ key: "edit" }));
  mountFrame(`#/cal/week/2026-11-17/e/firing@${at}`, world, NONE, { words: calmail });
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(form.getByRole("textbox", { name: "Event title" }), { target: { value: "Glaze check" } });
  fireEvent.change(form.getByRole("textbox", { name: "Start time" }), { target: { value: "09:15" } });
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /Only this event/ }));
  await vi.waitFor(() => expect(watch).toHaveBeenCalledTimes(1));
  const refuse = watch.mock.calls[0]![2];
  act(() => refuse({ kind: "refused", word: "read_only", details: null }, "write-id"));
  fireEvent.click(await screen.findByRole("button", { name: "Reopen draft" }));
  const reopened = within(await screen.findByRole("dialog", { name: "Edit event" }));
  expect(reopened.getByRole("textbox", { name: "Event title" })).toHaveProperty("value", "Glaze check");
  expect(reopened.getByRole("textbox", { name: "Start time" })).toHaveProperty("value", "09:15");
});

it("shows each invited person's full address and counts only guests' replies", async () => {
  const host = { name: "Finch Hall", address: ["host", "example.com"].join("@") };
  const visitor = { ...guest, name: "Ivy Beck", address: ["ivy", "example.com"].join("@") };
  openWithMailboxes(
    meeting({ organizer: host, invitees: [visitor, { ...guest, ...host, answer: "none" }] }),
    async () => [mailbox(host.address)],
  );
  const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
  const trigger = card.getByRole("button", { name: "Invitees" });
  expect(card.queryByText(/no answer/)).toBeNull();
  fireEvent.click(trigger);
  const list = within(card.getByRole("region", { name: "Invitees" }));
  expect(list.getByText(visitor.address)).toBeTruthy();
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const chip = screen.getByRole("button", { name: /^Ivy Beck/ });
  expect(chip.textContent).toContain(visitor.address);
  expect(chip.textContent).toContain("yes");
});

it.each(["google", "microsoft", "caldav"] as const)(
  "refuses a Friday-only rule on a Tuesday master in the %s editor",
  async (provider) => {
    const record = meeting({
      start: { kind: "date", value: "20261117" },
      end: { kind: "date", value: "20261118" },
      startsAt: "2026-11-17T00:00:00Z",
      repeat: { rules: ["FREQ=WEEKLY;BYDAY=TU,FR"], added: [], excluded: [] },
    });
    const world = eventWorld(record);
    world.put(
      "calendar_connection",
      "conn-1",
      connectionRecord({ provider, repeatShapes: ["weekly/never"] }),
    );
    const press = vi.fn(async () => ({ key: "edit" }));
    world.port.press = press;
    mountFrame(`#/cal/week/2026-11-20/e/firing@${Date.UTC(2026, 10, 20)}`, world, NONE);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const form = within(screen.getByRole("dialog", { name: "Edit event" }));
    fireEvent.click(form.getByRole("button", { name: "Repeat" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Every week on Friday" }));
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /All events/ }));
    await act(async () => {});
    expect(form.getByText("This calendar cannot keep this repeat rule.")).toBeTruthy();
    expect(press).not.toHaveBeenCalled();
  },
);

it("changes only the ending in Custom on a read-back last-Friday rule", async () => {
  const record = meeting({
    start: { kind: "zoned", value: "20261127T090000", zone: ZURICH },
    end: { kind: "zoned", value: "20261127T100000", zone: ZURICH },
    startsAt: "2026-11-27T08:00:00Z",
    repeat: { rules: ["FREQ=MONTHLY;UNTIL=20270226;BYDAY=FR;BYSETPOS=-1"], added: [], excluded: [] },
  });
  const world = eventWorld(record);
  world.put(
    "calendar_connection",
    "conn-1",
    connectionRecord({
      provider: "microsoft",
      repeatShapes: ["monthly_last_weekday/until"],
    }),
  );
  const press = vi.fn(async () => ({ key: "edit" }));
  world.port.press = press;
  mountFrame(`#/cal/week/2026-11-27/e/firing@${Date.UTC(2026, 10, 27, 8)}`, world, NONE);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.click(form.getByRole("button", { name: "Repeat" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Custom…" }));
  fireEvent.click(screen.getByRole("button", { name: "On date" }));
  pickDay(screen.getByRole("dialog", { name: "Custom…" }), "2027-04-30");
  const done = screen.getByRole<HTMLButtonElement>("button", { name: "Done" });
  expect(done.disabled).toBe(false);
  fireEvent.click(done);
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /All events/ }));
  await vi.waitFor(() =>
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        change: { repeat: expect.stringMatching(/BYDAY=-1FR;UNTIL=20270430T070000Z/) },
      }),
    ),
  );
});

it("shows the confirmed acceptance and no reply for an invitee being added", async () => {
  const newGuest = {
    ...guest,
    name: "Fern Pike",
    address: ["fern", "example.test"].join("@"),
    answer: "none" as const,
  };
  const record = meeting({ invitees: [guest] });
  const world = eventWorld(record);
  const base = world.port.events()[0]!;
  world.port.events = () => [
    {
      ...base,
      waiting: "provider",
      record: { ...record, invitees: [{ ...guest, answer: "none" }, newGuest] },
    },
  ];
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: calmail });
  const form = within(await screen.findByRole("dialog", { name: record.title }));
  const trigger = form.getByRole("button", { name: "Invitees" });
  expect(within(trigger).getByText("1 yes", { exact: true })).toBeTruthy();
  fireEvent.click(trigger);
  const list = within(form.getByRole("region", { name: "Invitees" }));
  const accepted = list.getByText(guest.name!).closest("li")!;
  expect(within(accepted).getByText("yes", { exact: true })).toBeTruthy();
  const pending = list.getByText(newGuest.name).closest("li")!;
  expect(within(pending).getByText("Pending", { exact: true })).toBeTruthy();
  expect(list.queryByText(/no answer/i)).toBeNull();
});

it("reopens the refused edit of a generated occurrence with the changed words and times", async () => {
  const at = String(Date.UTC(2026, 10, 17, 8));
  const record = meeting({
    startsAt: "2026-11-16T08:00:00Z",
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
  });
  const world = eventWorld(record);
  const watch = vi.fn();
  Object.assign(world.port, { watchEdit: watch });
  world.port.press = vi.fn(async () => ({ key: "edit" }));
  mountFrame(`#/cal/week/2026-11-17/e/firing@${at}`, world, NONE, { words: calmail });
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(form.getByRole("textbox", { name: "Event title" }), { target: { value: "Glaze check" } });
  fireEvent.change(form.getByRole("textbox", { name: "Start time" }), { target: { value: "09:15" } });
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /Only this event/ }));
  await vi.waitFor(() => expect(watch).toHaveBeenCalledTimes(1));
  const refuse = watch.mock.calls[0]![2];
  act(() => refuse({ kind: "refused", word: "read_only", details: null }, "write-id"));
  fireEvent.click(await screen.findByRole("button", { name: "Reopen draft" }));
  const reopened = within(await screen.findByRole("dialog", { name: "Edit event" }));
  expect(reopened.getByRole("textbox", { name: "Event title" })).toHaveProperty("value", "Glaze check");
  expect(reopened.getByRole("textbox", { name: "Start time" })).toHaveProperty("value", "09:15");
});

it.each([
  { kind: "instant", value: "20261025T013000Z" },
  { kind: "zoned", value: "20261025T013000", zone: "UTC" },
] as const)("reopens a trip ending in the second repeated hour from a $kind provider end", (end) => {
  const record = meeting({ start: { kind: "zoned", value: "20261024T223000", zone: ZURICH }, end });
  const { draft, timeEditable } = draftOfRecord(record, ZURICH);
  expect(timeEditable).toBe(true);
  expect(draft).toMatchObject({ day: "2026-10-24", endDay: "2026-10-25", from: "22:30", to: "02:30" });
  expect(
    eventChanges(record, { ...draft, to: "03:00", laterEnd: undefined }, calendarRecord(), ZURICH),
  ).toMatchObject({ start: record.start, end: { kind: "zoned", zone: ZURICH, value: "20261025T030000" } });
});

it("keeps a saved overnight event's end date when editing its end time", async () => {
  const record = meeting({
    start: { kind: "zoned", value: "20261116T220000", zone: ZURICH },
    end: { kind: "zoned", value: "20261117T020000", zone: ZURICH },
  });
  const { world } = open(record);
  const press = vi.fn(async () => ({ key: "change" }));
  world.port.press = press;
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(form.getByRole("textbox", { name: "End time" }), { target: { value: "23:00" } });
  expect(form.getByRole("button", { name: "End date" }).textContent).toBe("Tue 17 Nov");
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        change: { start: record.start, end: { kind: "zoned", value: "20261117T230000", zone: ZURICH } },
      }),
    ),
  );
});

it("leaves an exact saved end untouched when its displayed date is chosen again", async () => {
  const record = meeting({
    start: { kind: "zoned", value: "20261024T223000", zone: ZURICH },
    end: { kind: "instant", value: "20261025T013000Z" },
  });
  const world = eventWorld(record);
  mountFrame("#/cal/week/2026-10-24/e/firing", world, NONE, { words: calmail });
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("dialog", { name: "Edit event" }));
  expect(form.getByText("5 hours")).toBeTruthy();
  const save = form.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(save.disabled).toBe(true);
  fireEvent.click(form.getByRole("button", { name: "End date" }));
  const picker = screen.getByRole("dialog", { name: "End date" });
  fireEvent.click(dayIn(picker, "2026-10-25"));
  expect(form.getByText("5 hours")).toBeTruthy();
  expect(save.disabled).toBe(true);
});

it.each([
  ["autumn", "20261024T223000", "20261025T023000", "20261031T223000", "20261101T023000", 60],
  ["spring", "20260328T223000", "20260329T013000", "20260404T223000", "20260405T013000", 120],
] as const)(
  "saves the end preview's elapsed interval when resizing all events across %s",
  (_season, first, last, start, end, minutes) => {
    const time = (value: string): CalendarTime => ({ kind: "zoned", zone: ZURICH, value });
    const record = meeting({
      start: time(first),
      end: time(last),
      repeat: { rules: ["FREQ=WEEKLY"], added: [], excluded: [] },
    });
    const zones = readerZones();
    const face = { start: eventTimeOf(time(start))!, end: eventTimeOf(time(end))! } as CalendarEventFace;
    const current = { record, exception: null } as EditableEvent;
    const drag = { kind: "resize-time", edge: "end", minutes } as const;
    const preview = changedTimes(drag, face, ZURICH, zones)!;
    const action = reviewedEventAct(
      drag,
      face,
      current,
      { kind: "record" },
      ZURICH,
      zones,
      () => "new-trip",
      {
        organizer: null,
        guests: [],
      },
    );
    expect(action?.kind).toBe("calendar_event_update");
    if (action?.kind !== "calendar_event_update") throw new Error("The series was not resized");
    const elapsed = (start: CalendarTime, end: CalendarTime) => {
      const range = boundariesOf({ start: eventTimeOf(start)!, end: eventTimeOf(end)! }, ZURICH, zones)!;
      return (range.last - range.first) / 3_600_000;
    };
    expect(elapsed(preview.start, preview.end)).toBe(5);
    expect(action.change.start).toEqual(record.start);
    expect(elapsed(action.change.start!, action.change.end!)).toBe(5);
  },
);

it("writes the edited clock time as an exact instant for a CalDAV exception", () => {
  const record = meeting({
    recurrenceId: String(Date.UTC(2026, 10, 13, 17)),
    start: { kind: "zoned", value: "20261113T180000", zone: ZURICH },
    end: { kind: "instant", value: "20261115T100000Z" },
    repeat: { rules: ["FREQ=WEEKLY"], added: [], excluded: [] },
  });
  const { draft, timeEditable } = draftOfRecord(record, ZURICH);
  expect(timeEditable).toBe(true);
  expect(draft.to).toBe("11:00");
  expect(eventChanges(record, { ...draft, to: "12:00" }, calendarRecord(), ZURICH)).toMatchObject({
    start: record.start,
    end: { kind: "instant", value: "20261115T110000Z" },
  });
});

it("keeps the edited thirty minutes when shortening every occurrence of a spring trip", () => {
  const time = (value: string): CalendarTime => ({ kind: "zoned", zone: ZURICH, value });
  const master = meeting({
    start: time("20260328T223000"),
    end: time("20260330T003000"),
    repeat: { rules: ["FREQ=WEEKLY"], added: [], excluded: [] },
  });
  const shown = { ...master, start: time("20260404T223000"), end: time("20260405T233000") };
  const { draft, timeEditable } = draftOfRecord(shown, ZURICH);
  expect(timeEditable).toBe(true);
  const edit = { ...draft, endDay: "2026-04-04", to: "23:00" };
  const patch = eventChanges(shown, edit, calendarRecord(), ZURICH)!;
  expect(patch.end).toEqual(time("20260404T230000"));
  expect(patchOnScope(patch, { kind: "record" }, master, shown)).toMatchObject({
    start: master.start,
    end: time("20260328T230000"),
  });
});

it("withholds copy destinations for a Google event whose fields cannot be copied", async () => {
  const record = meeting({ googleDefaultEvent: true, portableCopy: undefined });
  const { world } = open(record);
  act(() => {
    world.put("calendar_connection", "conn-1", connectionRecord({ provider: "google" }));
    world.put("calendar_connection", "work", connectionRecord({ id: "work", provider: "microsoft" }));
    world.put("calendar", "team", calendarRecord({ id: "team", name: "Team", access: "writer" }));
    world.put("calendar", "work", calendarRecord({ id: "work", name: "Work", connectionId: "work" }));
  });
  const read = within(await screen.findByRole("dialog", { name: record.title }));
  fireEvent.click(read.getByRole("button", { name: "Edit" }));
  const editor = within(await screen.findByRole("dialog", { name: "Edit event" }));
  expect(editor.getByRole("button", { name: "Calendar" })).toHaveProperty("disabled", true);
  expect(editor.getByText("This event cannot move to another calendar.")).toBeTruthy();
});

it("offers writable calendars by account and saves the selected destination from the month editor", async () => {
  const record = meeting({
    start: { kind: "date", value: "20261121" },
    end: { kind: "date", value: "20261122" },
    startsAt: new Date(Date.UTC(2026, 10, 21)).toISOString(),
  });
  const world = mirror();
  world.put("calendar_event", record.id, record);
  const press = vi.fn(async () => ({ key: "move" }));
  world.port.press = press;
  world.port.verdict = () => ({ kind: "taken", write: null });
  for (const [id, label, provider] of [
    ["conn-1", "Studio Google", "google"],
    ["personal", "Personal Google", "google"],
    ["work", "Work Outlook", "microsoft"],
  ] as const)
    world.put("calendar_connection", id, connectionRecord({ id, label, provider }));
  for (const [id, name, connectionId, access] of [
    ["alder", "Alder", "conn-1", "owner"],
    ["cal-1", "Studio", "conn-1", "owner"],
    ["studio-team", "Studio team", "conn-1", "writer"],
    ["home", "Home", "personal", "owner"],
    ["work-team", "Work team", "work", "writer"],
    ["holidays", "Holidays", "personal", "reader"],
  ] as const)
    world.put("calendar", id, calendarRecord({ id, name, connectionId, access }));
  mountFrame("#/cal/month/2026-11-21/e/firing", world, NONE);

  const read = within(await screen.findByRole("dialog", { name: record.title }));
  fireEvent.click(read.getByRole("button", { name: "Edit" }));
  const editor = within(await screen.findByRole("dialog", { name: "Edit event" }));
  fireEvent.click(editor.getByRole("button", { name: "Calendar" }));
  const menu = within(await editor.findByRole("menu", { name: "Move to another calendar" }));
  const studio = within(menu.getByRole("group", { name: "Studio Google" }));
  expect(studio.getAllByRole("menuitemradio")).toEqual([
    studio.getByRole("menuitemradio", { name: /^Alder/ }),
    studio.getByRole("menuitemradio", { name: /^Studio(?: Google)?$/, checked: true }),
    studio.getByRole("menuitemradio", { name: /^Studio team/, checked: false }),
  ]);
  expect(
    within(menu.getByRole("group", { name: "Personal Google" })).getByRole("menuitemradio", {
      name: /^Home/,
    }),
  ).toBeTruthy();
  const work = within(menu.getByRole("group", { name: "Work Outlook" }));
  expect(menu.getAllByRole("menuitemradio")).toHaveLength(5);
  fireEvent.click(work.getByRole("menuitemradio", { name: /^Work team/ }));
  expect(press).not.toHaveBeenCalled();
  expect(editor.getByRole("button", { name: "Calendar" }).textContent).toBe("Work team");
  fireEvent.click(editor.getByRole("button", { name: "Save" }));
  await vi.waitFor(() =>
    expect(press).toHaveBeenCalledWith({
      kind: "calendar_event_move",
      eventId: record.id,
      base: record.updatedAt,
      toCalendarId: "work-team",
      copyThenRemove: true,
    }),
  );
});

it.each(["same account", "another account"])(
  "moves an Outlook all-day event from the editor to %s",
  async (route) => {
    const record = meeting({
      start: { kind: "date", value: "20261116" },
      end: { kind: "date", value: "20261117" },
      startsAt: new Date(Date.UTC(2026, 10, 16)).toISOString(),
    });
    const { world } = open(record);
    const press = vi.fn(async () => ({ key: "move" }));
    world.port.press = press;
    world.port.verdict = () => ({ kind: "taken", write: null });
    act(() => {
      world.put("calendar_connection", "conn-1", connectionRecord({ provider: "microsoft" }));
      world.put(
        "calendar_connection",
        "elsewhere",
        connectionRecord({ id: "elsewhere", provider: "caldav" }),
      );
      world.put(
        "calendar",
        "home",
        calendarRecord({
          id: "home",
          name: "Home",
          connectionId: route === "same account" ? "conn-1" : "elsewhere",
        }),
      );
    });
    const read = within(await screen.findByRole("dialog", { name: record.title }));
    fireEvent.click(read.getByRole("button", { name: "Edit" }));
    const editor = within(await screen.findByRole("dialog", { name: "Edit event" }));
    fireEvent.click(editor.getByRole("button", { name: "Calendar" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /^Home/ }));
    expect(press).not.toHaveBeenCalled();
    fireEvent.click(editor.getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(press).toHaveBeenCalledWith({
        kind: "calendar_event_move",
        eventId: record.id,
        base: record.updatedAt,
        toCalendarId: "home",
        copyThenRemove: true,
      }),
    );
  },
);

it("explains why an invited event stays in its calendar", async () => {
  const record = meeting({ organizer, invitees: [guest], myAnswer: "accepted", ownOrganizer: false });
  const { world } = open(record);
  act(() => {
    world.put("calendar", "home", calendarRecord({ id: "home", name: "Home" }));
  });
  const toolbar = within(await screen.findByRole("toolbar", { name: "Event actions" }));
  fireEvent.click(toolbar.getByRole("button", { name: "More" }));
  expect(await screen.findByText("Only the organizer can move this event to another calendar.")).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Move to another calendar" })).toBeNull();
});

it("warns an organizer before moving a meeting to another account", async () => {
  const record = meeting({ organizer, ownOrganizer: true, invitees: [guest], googleDefaultEvent: true });
  const world = openWithMailboxes(record, async () => [mailbox(organizer.address)]);
  const press = vi.fn(async () => ({ key: "move" }));
  world.port.press = press;
  world.port.verdict = () => ({ kind: "taken", write: null });
  act(() => {
    world.put("calendar_connection", "conn-1", connectionRecord({ provider: "google" }));
    world.put(
      "calendar_connection",
      "elsewhere",
      connectionRecord({ id: "elsewhere", provider: "microsoft" }),
    );
    world.put(
      "calendar",
      "personal",
      calendarRecord({ id: "personal", name: "Personal", connectionId: "elsewhere" }),
    );
  });
  const read = within(await screen.findByRole("dialog", { name: record.title }));
  fireEvent.click(read.getByRole("button", { name: "Edit" }));
  const editor = within(await screen.findByRole("dialog", { name: "Edit event" }));
  fireEvent.click(editor.getByRole("button", { name: "Calendar" }));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: /^Personal/ }));
  expect(press).not.toHaveBeenCalled();
  fireEvent.click(editor.getByRole("button", { name: "Save" }));
  expect(press).not.toHaveBeenCalled();
  const confirmation = within(await screen.findByRole("dialog", { name: "Move to Personal" }));
  expect(
    confirmation.getByText(
      "Invitees get an updated invitation and may receive a cancellation for the original event.",
    ),
  ).toBeTruthy();
  fireEvent.click(confirmation.getByRole("button", { name: "Move" }));
  await vi.waitFor(() =>
    expect(press).toHaveBeenCalledWith({
      kind: "calendar_event_move",
      eventId: record.id,
      base: record.updatedAt,
      toCalendarId: "personal",
      copyThenRemove: true,
      audience: { organizer: organizer.address, guests: [guest.address] },
    }),
  );
});

function annualEvent() {
  return meeting({
    start: { kind: "date", value: "20240128" },
    end: { kind: "date", value: "20240129" },
    startsAt: new Date(Date.UTC(2024, 0, 28)).toISOString(),
    endsAt: new Date(Date.UTC(2024, 0, 29)).toISOString(),
    repeat: { rules: ["FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=28"], added: [], excluded: [] },
    alarms: [{ minutesBefore: 900, method: "notice" }],
  });
}

const annualRoute = `#/cal/month/2027-01-28/e/firing@${Date.UTC(2027, 0, 28)}`;

it.each(["caldav", "google", "microsoft"] as const)(
  "edits a writable %s birthday from month view",
  async (provider) => {
    const world = eventWorld(annualEvent());
    world.put(
      "calendar_connection",
      "conn-1",
      connectionRecord({ provider, repeatShapes: ["yearly_by_date/never"] }),
    );
    world.put("calendar", "cal-1", calendarRecord({ access: "writer" }));
    const press = vi.fn(async () => ({ key: "change" }));
    world.port.press = press;
    mountFrame(annualRoute, world, NONE);
    const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    fireEvent.click(card.getByRole("button", { name: "Edit" }));
    const editor = within(screen.getByRole("dialog", { name: "Edit event" }));
    expect(editor.getByRole("button", { name: "Repeat" }).textContent).toBe("Every year on 28 January");
    expect(editor.getByRole("button", { name: "Alert" }).hasAttribute("disabled")).toBe(false);
    fireEvent.change(editor.getByRole("textbox", { name: "Event title" }), { target: { value: "Birthday" } });
    fireEvent.click(editor.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /All events/ }));
    await vi.waitFor(() =>
      expect(press).toHaveBeenCalledWith(
        expect.objectContaining({
          eventId: "firing",
          scope: { kind: "record" },
          change: { title: "Birthday" },
          audience: { organizer: null, guests: [] },
        }),
      ),
    );
  },
);

it("fits the German repeat label on the birthday card and shows the previous day's time", async () => {
  const world = eventWorld(annualEvent());
  mountFrame(annualRoute, world, NONE, { locale: "de", words: calendarDe });
  const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
  const label = card.getByText("Wiederholen");
  expect(getComputedStyle(label).whiteSpace).toBe("nowrap");
  expect(card.getByText("Am Vortag um 09:00")).toBeTruthy();
});

it("lets a guest-free shared CalDAV birthday be edited before delete scopes arrive", async () => {
  const world = eventWorld({ ...annualEvent(), deleteMembers: undefined, deleteScopes: undefined });
  world.put("calendar", "cal-1", calendarRecord({ access: "writer" }));
  mountFrame(annualRoute, world, NONE);
  const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
  expect(card.getByRole("button", { name: "Edit" })).toBeTruthy();
  expect(card.queryByRole("button", { name: "Delete" })).toBeNull();
});

it("keeps extra dates when renaming a birthday", async () => {
  const event = annualEvent();
  const world = eventWorld({
    ...event,
    repeat: { ...event.repeat!, added: [{ kind: "date", value: "20270129" }] },
  });
  const press = vi.fn(async () => ({ key: "change" }));
  world.port.press = press;
  mountFrame(annualRoute, world, NONE);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const editor = within(screen.getByRole("dialog", { name: "Edit event" }));
  fireEvent.change(editor.getByRole("textbox", { name: "Event title" }), { target: { value: "Birthday" } });
  fireEvent.click(editor.getByRole("button", { name: "Save" }));
  await screen.findByRole("menuitem", { name: /All events/ });
  expect(screen.queryByRole("menuitem", { name: /This and following/ })).toBeNull();
  expect(screen.getByRole("menuitem", { name: /^Only this event/ })).toBeTruthy();
  fireEvent.click(await screen.findByRole("menuitem", { name: /All events/ }));
  await vi.waitFor(() =>
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: "firing",
        scope: { kind: "record" },
        change: { title: "Birthday" },
      }),
    ),
  );
});

it.each(["record", "following"] as const)("moves the birthday date for the %s scope only", (kind) => {
  const master = annualEvent();
  const shown = {
    ...master,
    start: { kind: "date", value: "20270128" } as const,
    end: { kind: "date", value: "20270129" } as const,
  };
  const patch = {
    start: { kind: "date", value: "20270129" },
    end: { kind: "date", value: "20270130" },
  } as const;
  const at = String(Date.UTC(2027, 0, 28));
  const scope = kind === "record" ? ({ kind } as const) : ({ kind, at, newEventId: "next" } as const);
  const moved = patchOnScope(patch, scope, master, shown);
  expect(moved?.repeat).toBe("FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=29");
  expect(moved?.start?.value).toBe(kind === "record" ? "20240129" : "20270129");
  expect(patchOnScope(patch, { kind: "occurrence", at }, master, shown)).toEqual(patch);
});

it("explains how to change a birthday on a view-only calendar", async () => {
  const world = eventWorld(annualEvent());
  world.put("calendar", "cal-1", calendarRecord({ access: "reader" }));
  mountFrame(annualRoute, world, NONE);
  const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
  expect(card.getByText("Ask the person who shared this calendar for editing access.")).toBeTruthy();
  expect(card.queryByRole("button", { name: "Edit" })).toBeNull();
});

it("applies a later birthday's shift to the original day when its end is implicit", () => {
  const master = { ...annualEvent(), end: null };
  const shown = {
    ...master,
    start: { kind: "date", value: "20270128" } as const,
    end: { kind: "date", value: "20270129" } as const,
  };
  const patch = {
    start: { kind: "date", value: "20270129" },
    end: { kind: "date", value: "20270130" },
  } as const;
  expect(patchOnScope(patch, { kind: "record" }, master, shown)).toEqual({
    start: { kind: "date", value: "20240129" },
    end: { kind: "date", value: "20240130" },
    repeat: "FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=29",
  });
});

it("offers the new date for a counted birthday without choosing a different end", () => {
  const master = annualEvent();
  const repeat = { rules: [master.repeat!.rules[0] + ";COUNT=5"], added: [], excluded: [] };
  const scope = { kind: "following", at: String(Date.UTC(2027, 0, 28)), newEventId: "next" } as const;
  const patch = {
    start: { kind: "date", value: "20270129" },
    end: { kind: "date", value: "20270130" },
  } as const;
  expect(patchOnScope(patch, scope, { ...master, repeat }, master)?.repeat).toBe(
    "FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=29;COUNT=5",
  );
});

it.each([
  [
    "FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=28",
    "20240128",
    "20270128",
    "20240301",
    "FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=1",
  ],
  ["FREQ=MONTHLY;BYMONTHDAY=28", "20270128", "20270228", "20270201", "FREQ=MONTHLY;BYMONTHDAY=1"],
])("keeps March first when moving all dates of %s", (rule, first, selected, expected, next) => {
  const date = (value: string) => ({ kind: "date" as const, value });
  const master = {
    ...annualEvent(),
    start: date(first),
    end: date(first.slice(0, 6) + "29"),
    repeat: { rules: [rule], added: [], excluded: [] },
  };
  const shown = {
    ...master,
    start: date(selected),
    end: date(selected === "20270228" ? "20270301" : "20270129"),
  };
  expect(
    patchOnScope({ start: date("20270301"), end: date("20270302") }, { kind: "record" }, master, shown),
  ).toEqual({
    start: date(expected),
    end: date(expected.slice(0, 6) + "02"),
    repeat: next,
  });
});

it("confirms the saved birthday title and series scope", async () => {
  const world = eventWorld(annualEvent());
  world.port.press = vi.fn(async () => ({ key: "rename" }));
  world.port.verdict = () => ({ kind: "taken", write: null });
  mountFrame(annualRoute, world, NONE);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Event title" }), { target: { value: "Birthday" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /All events/ }));
  await vi.waitFor(() => expect(standingReports().join(" ")).toContain("Saved all events in “Birthday”"));
  const saved = screen
    .getAllByRole("status")
    .find((status) => status.textContent?.includes("Saved all events in “Birthday”"));
  expect(saved?.querySelector(".oh-nowrap > .oh-dot")).toBeTruthy();
});

it("wraps the full access explanation on the birthday card", async () => {
  const world = eventWorld(annualEvent());
  world.put("calendar", "cal-1", calendarRecord({ access: "reader" }));
  mountFrame(annualRoute, world, NONE);
  const explanation = await screen.findByText("Your calendar provider grants viewing access only.");
  expect(explanation.closest(".oh-ecard-text")).toBeNull();
});

it("does not submit a counted leap birthday that skips the requested occurrence", () => {
  const date = (value: string) => ({ kind: "date" as const, value });
  const master = {
    ...annualEvent(),
    start: date("20240229"),
    end: date("20240301"),
    repeat: { rules: ["FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29;COUNT=2"], added: [], excluded: [] },
  };
  const shown = { ...master, start: date("20280229"), end: date("20280301") };
  expect(
    patchOnScope({ start: date("20280301"), end: date("20280302") }, { kind: "record" }, master, shown),
  ).toBeNull();
});

it("moves the inclusive end in the following birthday draft", () => {
  const date = (value: string) => ({ kind: "date" as const, value });
  const master = {
    ...annualEvent(),
    repeat: { rules: ["FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=28;UNTIL=20290128"], added: [], excluded: [] },
  };
  const shown = { ...master, start: date("20270128"), end: date("20270129") };
  const scope = { kind: "following", at: String(Date.UTC(2027, 0, 28)), newEventId: "next" } as const;
  expect(patchOnScope({ start: date("20270129"), end: date("20270130") }, scope, master, shown)?.repeat).toBe(
    "FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=29;UNTIL=20290129",
  );
});

it("finds the same city spellings in the zone picker as in a quick entry", async () => {
  open(meeting());
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByRole("button", { name: "Time zone" }));
  const picker = within(screen.getByRole("dialog", { name: "Time zone" }));
  for (const [query, name] of [
    ["Zürich", "Europe/Zurich"],
    ["Lissabon", "Europe/Lisbon"],
    ["GMT", "UTC"],
  ]) {
    fireEvent.change(picker.getByRole("textbox"), { target: { value: query } });
    expect(picker.getByRole("menuitemradio", { name })).toBeTruthy();
  }
});

it("explains an empty time zone search and clears the message on a match", async () => {
  open(meeting());
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByRole("button", { name: "Time zone" }));
  const picker = within(screen.getByRole("dialog", { name: "Time zone" }));
  const field = picker.getByRole("textbox");
  fireEvent.change(field, { target: { value: "Atlantis" } });
  expect(picker.getByRole("status").textContent).toBe("No time zone matches your search.");
  fireEvent.change(field, { target: { value: "London" } });
  // It stands empty between two messages, so that the next one is announced.
  expect(picker.getByRole("status").textContent).toBe("");
});

it("keeps Delete on an attendee's open occurrence local and offers to decline", async () => {
  const record = meeting({
    organizer,
    invitees: [guest],
    myAnswer: "accepted",
    hideAttendee: guest.address,
    repeat: { rules: ["FREQ=WEEKLY;COUNT=3"], added: [], excluded: [] },
  });
  const at = String(Date.UTC(2026, 10, 16, 8));
  const world = openWithMailboxes(
    record,
    async () => [mailbox(guest.address)],
    "#/cal/week/2026-11-16/e/firing@" + at,
  );
  const hold = vi.fn(async () => ({
    key: "held",
    deadline: Date.now() + 4000,
    remainingMs: () => 4000,
    undo: async () => true,
  }));
  world.port.holdDelete = hold;
  world.port.press = vi.fn();
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  fireEvent.click(card.getByRole("button", { name: "Event actions" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
  expect(screen.getByRole("menuitem", { name: "Decline and notify organizer" })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "Hide in ohcal" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Only this event" }));
  expect(hold).toHaveBeenCalledWith(
    expect.objectContaining({
      localOnly: true,
      hide: true,
      scope: { kind: "occurrence", at },
      copy: { calendarId: record.calendarId, attendee: guest.address },
    }),
    expect.any(Number),
  );
  expect(world.port.press).not.toHaveBeenCalled();
});

it.each(["google", "microsoft"] as const)(
  "offers only supported scopes on a cached %s meeting with a skipped date",
  async (provider) => {
    const at = Date.UTC(2026, 10, 17);
    const record = meeting({
      organizer,
      ownOrganizer: true,
      invitees: [guest],
      start: { kind: "date", value: "20261116" },
      end: { kind: "date", value: "20261117" },
      startsAt: new Date(Date.UTC(2026, 10, 16)).toISOString(),
      repeat: {
        rules: ["FREQ=DAILY;COUNT=4"],
        added: [],
        excluded: [{ kind: "date", value: "20261116" }],
      },
      deleteMembers: undefined,
      deleteScopes: undefined,
    });
    const world = eventWorld(record);
    world.put("calendar_connection", "conn-1", connectionRecord({ provider }));
    mountFrame(`#/cal/week/2026-11-17/e/firing@${at}`, world, NONE, { words: calmail });
    const card = within(await screen.findByRole("dialog", { name: record.title }));
    fireEvent.click(card.getByRole("button", { name: "Event actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const choices = within(await screen.findByRole("dialog", { name: /^Delete / }));
    expect(choices.getByRole("menuitem", { name: "Only this event" })).toBeTruthy();
    expect(choices.getByRole("menuitem", { name: "All events" })).toBeTruthy();
    expect(choices.queryByRole("menuitem", { name: "This and following" })).toBeNull();
  },
);

it.each(["google", "microsoft"] as const)(
  "offers edits while a capable %s connection is failing",
  async (provider) => {
    const world = eventWorld(meeting());
    world.put("calendar_connection", "conn-1", {
      ...connectionRecord({ provider, status: "failing" }),
      capabilities: ["guests"],
    });
    mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE);
    expect(await screen.findByRole("button", { name: "Edit" })).toBeTruthy();
  },
);

it.each(["microsoft", "caldav"] as const)(
  "uses the served %s limits when editing an alert or guest",
  async (provider) => {
    const world = eventWorld(meeting({ alarms: [{ minutesBefore: 15, method: "notice" }] }));
    world.put("calendar_connection", "conn-1", {
      ...connectionRecord({ provider }),
      capabilities: ["guests", "reminders_many"],
    });
    world.put("calendar", "cal-1", {
      ...calendarRecord(),
      autoSchedule: true,
      capabilities: provider === "microsoft" ? ["guests"] : ["reminders_many"],
    });
    mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { words: calmail });
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const form = within(screen.getByRole("dialog", { name: "Edit event" }));
    expect(!!form.queryByRole("button", { name: "and another" })).toBe(provider === "caldav");
    expect(!!form.queryByRole("button", { name: "Invitees" })).toBe(provider === "microsoft");
  },
);

it("explains why a CalDAV invitation cannot be answered until the calendar offers scheduling", async () => {
  const record = meeting({ organizer, invitees: [guest], myAnswer: "none" });
  const world = eventWorld(record);
  world.put("calendar_connection", "conn-1", {
    ...connectionRecord({ provider: "caldav" }),
    capabilities: [],
  });
  const calendar = calendarRecord({ access: "owner" });
  world.put("calendar", "cal-1", { ...calendar, capabilities: [] });
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, { calendarOnly: true, words: invitationsEn });
  const card = within(await screen.findByRole("dialog", { name: record.title }));
  const explanation = "This calendar cannot send replies to invitations.";
  expect(card.getByText(explanation)).toBeTruthy();
  expect(card.queryAllByRole("button", { name: /^(Yes|Maybe|No)$/ })).toEqual([]);

  act(() => world.put("calendar", "cal-1", { ...calendar, capabilities: ["guests"] }));
  for (const name of ["Yes", "Maybe", "No"]) expect(card.getByRole("button", { name })).toBeTruthy();
  expect(card.queryByText(explanation)).toBeNull();
});

it("includes the cancellation note on one meeting only when the calendar accepts it", () => {
  for (const provider of ["microsoft", "google", "caldav"] as const) {
    const connection = connectionRecord({ provider });
    const current = {
      record: meeting({ organizer, invitees: [guest] }),
      exception: null,
      connection,
      calendar: calendarRecord(),
    } as EditableEvent;
    const act = (event: EditableEvent) =>
      reviewedEventAct(
        { kind: "delete" },
        {} as CalendarEventFace,
        event,
        { kind: "record" },
        ZURICH,
        readerZones(),
        () => "unused",
        { organizer: organizer.address, guests: [guest.address] },
        "Practice cancelled",
      );
    expect(act(current)).not.toHaveProperty("cancellationMessage");
    const capable = act({
      ...current,
      connection: { ...connection, capabilities: provider === "microsoft" ? ["cancel_message"] : [] },
    });
    if (provider === "microsoft") expect(capable).toHaveProperty("cancellationMessage", "Practice cancelled");
    else expect(capable).not.toHaveProperty("cancellationMessage");
  }
});

function refusedChange(kind: "native" | "transfer" | "stale" | "update", preview = false, phone = false) {
  const record = meeting();
  const refusal = kind === "stale" ? "version_stale" : kind === "native" ? "expired" : "read_only";
  const base = { eventId: record.id, base: record.updatedAt };
  record.writes = [
    {
      id: "held",
      key: "change",
      state: "refused",
      part: null,
      at: UPDATED,
      reason: refusal,
      act:
        kind === "native" || kind === "transfer"
          ? {
              ...base,
              kind: "calendar_event_move",
              toCalendarId: "other",
              ...(kind === "transfer" ? { copyThenRemove: true as const } : {}),
            }
          : {
              ...base,
              kind: "calendar_event_update",
              scope: { kind: "record" },
              change: { title: "New title" },
            },
    },
  ];
  const world = eventWorld(record);
  const events = world.port.events();
  world.port.events = () => events.map((item) => ({ ...item, refusal, refusedWriteId: "held" }));
  const press = vi.fn(async () => ({ key: "unexpected" }));
  world.port.press = press;
  mountFrame("#/cal/week/2026-11-16/e/firing", world, NONE, {
    entry: preview ? { views: "mail-patterns" } : undefined,
    window: phone ? fakeWindow("phone") : undefined,
    words: { ...invitationsEn, ...eventEn },
  });
  return { port: world.port, press, card: screen.getByRole("dialog", { name: record.title }) };
}

async function cardDigest(card: HTMLElement, toolbar: HTMLElement) {
  const { createHash } = await import("node:crypto");
  const stable = (card.outerHTML + toolbar.outerHTML)
    .replace(/«r[0-9a-z]+»/g, "id")
    .replace(/_r_[a-z0-9]+_/g, "id");
  return createHash("sha256").update(stable).digest("hex");
}

it.each(["update", "native"] as const)(
  "preserves the refused %s desktop recovery actions by default",
  async (kind) => {
    const { card } = refusedChange(kind);
    const toolbar = screen.getByRole("toolbar", { name: "Event actions" });
    expect(await cardDigest(card, toolbar)).toBe(
      kind === "update"
        ? "8eaed071af0337644e0f743c0726846d4e1da9788856e3a78d19de03dafd2f7b"
        : "897ff922c26c96d6bd2ec6b6d0df618cbe3ea080cd3313e3dec5579892e8946e",
    );
    expect(within(toolbar).getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Edit" })).toBeTruthy();
    fireEvent.click(within(toolbar).getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: "Discard changes" })).toBeTruthy();
  },
);

it("ignores retry if the answer changed since the card rendered", async () => {
  const { port, press } = refusedChange("update");
  const retry = screen.getByRole("button", { name: "Try again" });
  const events = port.events();
  port.events = () => events.map((item) => ({ ...item, refusal: "answer_changed" as const }));
  fireEvent.click(retry);
  await act(async () => {});
  expect(press).not.toHaveBeenCalled();
});

it.each(["transfer", "stale"] as const)(
  "preserves the refused %s card and edit action by default",
  async (kind) => {
    const { card, press } = refusedChange(kind);
    const toolbar = screen.getByRole("toolbar", { name: "Event actions" });
    expect(await cardDigest(card, toolbar)).toBe(
      kind === "transfer"
        ? "91f8b2291dbf41178455604955d0d16af8094178f4b79802b2cc5463dcf36b3e"
        : "10f229a7fda271f0c9bacea5cb6e398b94f90fdebf13bd582851f38511a46721",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Edit" }));
    expect(await screen.findByRole("dialog", { name: "Edit event" })).toBeTruthy();
    expect(press).not.toHaveBeenCalled();
  },
);

it.each([false, true])("keeps both native move actions with preview %s", async (preview) => {
  const { card, press } = refusedChange("native", preview, true);
  const retry = within(card).getByRole("button", { name: "Try again" });
  const discard = within(card).getByRole("button", { name: preview ? "Discard" : "Discard changes" });
  expect(within(card).queryByRole("button", { name: "Review" })).toBeNull();
  fireEvent.click(retry);
  expect(press.mock.calls).toEqual([[{ kind: "calendar_write_retry", writeId: "held" }]]);
  await act(async () => {});
  fireEvent.click(discard);
  expect(press.mock.calls[1]).toEqual([{ kind: "calendar_write_dismiss", writeId: "held" }]);
  await act(async () => {});
});

it.each(["transfer", "stale"] as const)(
  "reviews a refused %s on the current copy in preview",
  async (kind) => {
    const { card, press } = refusedChange(kind, true);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Review" }));
    expect(await screen.findByRole("dialog", { name: "Edit event" })).toBeTruthy();
    expect(press).not.toHaveBeenCalled();
  },
);

for (const provider of ["google", "microsoft", "caldav"] as const) {
  it.each([true, false])(
    "offers one day and following on a changed " + provider + " meeting with guests %s",
    async (invited) => {
      const at = String(Date.UTC(2026, 10, 23, 8));
      const guests = invited ? [guest] : [];
      const member = { organizer: organizer.address, guests, range: false };
      const series = meeting({
        organizer,
        ownOrganizer: true,
        invitees: guests,
        repeat: { rules: ["FREQ=WEEKLY;BYDAY=MO"], added: [], excluded: [] },
        deleteScopes: provider === "caldav" ? ["record", "occurrence", "following"] : ["record"],
        deleteMembers: [
          { ...member, at: null },
          { ...member, at: Number(at) },
        ],
      });
      const day = meeting({
        organizer,
        ownOrganizer: true,
        invitees: guests,
        id: "changed",
        recurrenceId: at,
        title: "Early kiln check",
        occurrenceAt: new Date(Number(at)).toISOString(),
        startsAt: new Date(Number(at) - 3600000).toISOString(),
        endsAt: new Date(Number(at)).toISOString(),
        start: { kind: "zoned", value: ["20261123", "080000"].join("T"), zone: ZURICH },
        end: { kind: "zoned", value: ["20261123", "090000"].join("T"), zone: ZURICH },
      });
      const world = eventWorld(series);
      world.put("calendar_connection", "conn-1", connectionRecord({ provider }));
      world.put("calendar_event", day.id, day);
      const press = vi.fn(async () => ({ key: "remove" }));
      world.port.press = press;
      mountFrame("#/cal/week/2026-11-23/e/firing@" + at, world, NONE, { words: calmail });
      const card = within(await screen.findByRole("dialog", { name: day.title }));
      fireEvent.click(card.getByRole("button", { name: invited ? "Cancel meeting" : "Delete event" }));
      const menu = within(screen.getByRole("dialog", { name: /^Delete / }));
      expect(menu.getByRole("menuitem", { name: "All events" })).toBeTruthy();
      expect(menu.getByRole("menuitem", { name: "This and following" })).toBeTruthy();
      fireEvent.click(menu.getByRole("menuitem", { name: "Only this event" }));
      if (invited) fireEvent.click(await screen.findByRole("button", { name: "Send cancellation" }));
      await vi.waitFor(() =>
        expect(press).toHaveBeenCalledWith(
          expect.objectContaining({
            kind: "calendar_event_delete",
            eventId: provider === "caldav" ? series.id : day.id,
            scope: { kind: "occurrence", at },
            audience: { organizer: organizer.address, guests: guests.map((g) => g.address) },
          }),
        ),
      );
    },
  );

  it("declines just the changed " + provider + " invitation without cancelling for others", async () => {
    const at = String(Date.UTC(2026, 10, 23, 8));
    const copy = { organizer, invitees: [guest], myAnswer: "accepted" as const, hideAttendee: guest.address };
    const record = meeting({ ...copy, repeat: { rules: ["FREQ=WEEKLY"], added: [], excluded: [] } });
    const world = openWithMailboxes(
      record,
      async () => [mailbox(guest.address)],
      "#/cal/week/2026-11-23/e/firing@" + at,
    );
    const day = meeting({
      ...copy,
      id: "changed",
      recurrenceId: at,
      title: "Changed invitation",
      start: { kind: "zoned", value: ["20261123", "090000"].join("T"), zone: ZURICH },
      end: { kind: "zoned", value: ["20261123", "100000"].join("T"), zone: ZURICH },
      startsAt: new Date(Number(at)).toISOString(),
      endsAt: new Date(Number(at) + 3600000).toISOString(),
      occurrenceAt: new Date(Number(at)).toISOString(),
    });
    act(() => {
      world.put("calendar_connection", "conn-1", connectionRecord({ provider }));
      world.put("calendar_event", day.id, day);
    });
    const press = vi.fn(async () => ({ key: "reply" }));
    world.port.press = press;
    const card = within(await screen.findByRole("dialog", { name: day.title }));
    fireEvent.click(card.getByRole("button", { name: "Event actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Decline and notify organizer" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Only this event" }));
    expect(press).toHaveBeenCalledTimes(1);
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_answer",
        answer: "declined",
        eventId: day.id,
        scope: { kind: "occurrence", at },
        base: day.updatedAt + "/" + record.updatedAt,
      }),
    );
  });
}

it.each(["google", "microsoft"] as const)(
  "offers one %s occurrence after an earlier exception",
  async (provider) => {
    const at = Date.UTC(2026, 10, 23, 8);
    const member = { organizer: organizer.address, guests: [guest], range: false };
    const record = meeting({
      organizer,
      ownOrganizer: true,
      invitees: [guest],
      repeat: { rules: ["FREQ=WEEKLY;BYDAY=MO"], added: [], excluded: [] },
      deleteScopes: ["record"],
      deleteMembers: [
        { ...member, at: null },
        { ...member, at: Date.UTC(2026, 10, 16, 8) },
      ],
    });
    const world = eventWorld(record);
    world.put("calendar_connection", "conn-1", connectionRecord({ provider }));
    mountFrame("#/cal/week/2026-11-23/e/firing@" + at, world, NONE, { words: calmail });
    fireEvent.click(await screen.findByRole("button", { name: "Cancel event" }));
    const menu = within(screen.getByRole("dialog", { name: /^Delete / }));
    expect(menu.getByRole("menuitem", { name: "Only this event" })).toBeTruthy();
    if (provider === "google")
      expect(menu.getByRole("menuitem", { name: "This and following" })).toBeTruthy();
    else expect(menu.getByText(/earlier changes/)).toBeTruthy();
  },
);

it("confirms only the guests of the selected Google date when they differ", async () => {
  const at = Date.UTC(2026, 10, 23, 8);
  const member = { organizer: organizer.address, range: false };
  const series = meeting({
    organizer,
    ownOrganizer: true,
    invitees: [guest],
    repeat: { rules: ["FREQ=WEEKLY"], added: [], excluded: [] },
    deleteScopes: ["record"],
    deleteMembers: [
      { ...member, at: null, guests: [guest] },
      { ...member, at, guests: [] },
    ],
  });
  const world = eventWorld(series);
  world.put("calendar_connection", "conn-1", connectionRecord({ provider: "google" }));
  world.put(
    "calendar_event",
    "quiet",
    meeting({
      id: "quiet",
      organizer,
      ownOrganizer: true,
      recurrenceId: String(at),
      occurrenceAt: new Date(at).toISOString(),
      startsAt: new Date(at).toISOString(),
      endsAt: new Date(at + 3600000).toISOString(),
      start: { kind: "zoned", value: ["20261123", "090000"].join("T"), zone: ZURICH },
      end: { kind: "zoned", value: ["20261123", "100000"].join("T"), zone: ZURICH },
    }),
  );
  const press = vi.fn(async () => ({ key: "remove" }));
  world.port.press = press;
  mountFrame("#/cal/week/2026-11-23/e/firing@" + at, world, NONE, { words: calmail });
  fireEvent.click(await screen.findByRole("button", { name: "Cancel event" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Only this event" }));
  await vi.waitFor(() =>
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_delete",
        eventId: "quiet",
        scope: { kind: "occurrence", at: String(at) },
        audience: { organizer: organizer.address, guests: [] },
      }),
    ),
  );
});
