/** @vitest-environment jsdom */
/**
 * A meeting on a calendar whose account waits for its sign-in: the card carries a row that says why it cannot be
 * changed, with the same "Access" label the other read-only reasons use, in both languages.
 */
import type { ReactNode } from "react";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MailStateContext, type MailStateBinding } from "@ohmail/app-logic/mail-state";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { fakeMail, mountReader, READER_PLACE, WORDS as readerWords } from "../reader/support/mail.js";
import { calendar } from "../../src/calendar/entry.js";
import { fakeAddress } from "../support/fake-window.js";
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };
import calmail from "../../messages/calmail.en.json" with { type: "json" };
import eventDe from "../../messages/event.de.json" with { type: "json" };
import invitationsEn from "../../messages/invitations.en.json" with { type: "json" };
import invitationsDe from "../../messages/invitations.de.json" with { type: "json" };
import {
  calendarRecord,
  connectionRecord,
  mirror,
  UPDATED,
  ZURICH,
  WORDS as calendarWords,
} from "../calsetup/world.js";

const mailState = { state: { settled: true, owed: false } } as MailStateBinding;

function WithMailState({ children }: { children: ReactNode }) {
  return <MailStateContext.Provider value={mailState}>{children}</MailStateContext.Provider>;
}

function meeting(): CalendarEventRecord {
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
    place: null,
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
}

function open(record: CalendarEventRecord, lang: "en" | "de") {
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord({ status: "reconnect" }));
  world.put("calendar", "cal-1", calendarRecord());
  world.put("calendar_event", record.id, record);
  mountReader({
    letters: [],
    open: null,
    lang,
    host: {
      engine: Object.assign(fakeMail([]).engine, { store: world.engine.store }),
      calendar,
      products: "both",
      wires: { calendar: world.port },
      mailboxes: async () => [],
      places: { ohbox: READER_PLACE },
      address: fakeAddress("#/cal/week/2026-11-16/e/firing"),
    },
    words:
      lang === "en"
        ? { ...readerWords.en, ...calendarWords.en, ...calmail, ...invitationsEn }
        : { ...readerWords.de, ...calendarWords.de, ...calendarDe, ...eventDe, ...invitationsDe },
    wrapper: WithMailState,
  });
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("the card of a waiting calendar says why it cannot be changed", async () => {
  open(meeting(), "en");
  const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
  expect(card.getByText("Access")).toBeTruthy();
  expect(card.getByText("Reconnect this calendar in Settings.")).toBeTruthy();
  expect(card.queryByText("Your calendar provider grants viewing access only.")).toBeNull();
  expect(card.queryByText("This calendar is a subscription.")).toBeNull();
  expect(card.queryByText("This calendar only shares busy times.")).toBeNull();
});

it("says the same in German", async () => {
  open(meeting(), "de");
  const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
  expect(card.getByText("Zugriff")).toBeTruthy();
  expect(card.getByText("Verbinde diesen Kalender in den Einstellungen neu.")).toBeTruthy();
});
