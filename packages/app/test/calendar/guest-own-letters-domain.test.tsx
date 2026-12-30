/** @vitest-environment jsdom */
/**
 * A guest stored in its own letters is written to as well: the guests a new letter is asked for carry the wire form
 * of every address, two spellings of one address count once, an own address in either spelling is left out, and an
 * entry that is no address stays left out.
 */
import { useContext, type ReactNode } from "react";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MailStateContext, type MailStateBinding } from "@ohmail/app-logic/mail-state";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { fakeMail, mountReader, READER_PLACE, WORDS as readerWords } from "../reader/support/mail.js";
import { calendar } from "../../src/calendar/entry.js";
import { FrameContext } from "../../src/frame/commands.js";
import type { PlaceEntry } from "../../src/frame/contract.js";
import { fakeAddress } from "../support/fake-window.js";
import calmail from "../../messages/calmail.en.json" with { type: "json" };
import invitationsEn from "../../messages/invitations.en.json" with { type: "json" };
import {
  calendarRecord,
  connectionRecord,
  mirror,
  UPDATED,
  ZURICH,
  WORDS as calendarWords,
} from "../calsetup/world.js";

/* The wire form of the umlaut domain, as the platform itself spells it. */
const WIRED = `mira@${new URL("http://lüme.example/").hostname}`;

const mailState = { state: { settled: true, owed: false } } as MailStateBinding;

function WithMailState({ children }: { children: ReactNode }) {
  return <MailStateContext.Provider value={mailState}>{children}</MailStateContext.Provider>;
}

/** The place that writes, as a host that shows mail hands one: it says whom the letter is asked for. */
function WrittenGuests() {
  const draft = useContext(FrameContext)?.draft.current;
  return <p>{draft === null || draft === undefined ? "no letter" : draft.to.join(", ")}</p>;
}
const WRITE: PlaceEntry = {
  id: "write",
  body: "write",
  rail: null,
  panes: { kind: "wide", Wide: WrittenGuests },
};

function guest(address: string) {
  return { address, name: null, role: "required", answer: "none" } as const;
}

function meeting(invitees: readonly CalendarEventRecord["invitees"]): CalendarEventRecord {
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
    invitees: [...invitees],
    alarms: [],
    cut: false,
    writes: [],
    portableCopy: true,
    updatedAt: UPDATED,
  };
}

function mailbox(address: string) {
  return { id: address, address, addressIsOwn: true, status: "connected" };
}

function open(record: CalendarEventRecord, mailboxes: readonly unknown[]) {
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord());
  world.put("calendar", "cal-1", calendarRecord());
  world.put("calendar_event", record.id, record);
  mountReader({
    letters: [],
    open: null,
    host: {
      engine: Object.assign(fakeMail([]).engine, { store: world.engine.store }),
      calendar,
      products: "both",
      wires: { calendar: world.port },
      mailboxes: async () => [...mailboxes],
      places: { ohbox: READER_PLACE, write: WRITE },
      address: fakeAddress("#/cal/week/2026-11-16/e/firing"),
    },
    words: { ...readerWords.en, ...calendarWords.en, ...calmail, ...invitationsEn },
    wrapper: WithMailState,
  });
  return world;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("asks for every guest, an address stored in its own letters in the wire form", async () => {
  open(meeting([guest("mira@lüme.example"), guest("neri@lume.example")]), []);
  fireEvent.click(await screen.findByRole("button", { name: "Write to invitees" }));
  expect(await screen.findByText(`${WIRED}, neri@lume.example`)).toBeTruthy();
});

it("counts both spellings of one address once", async () => {
  open(meeting([guest("mira@lüme.example"), guest(WIRED)]), []);
  fireEvent.click(await screen.findByRole("button", { name: "Write to invitees" }));
  expect(await screen.findByText(WIRED)).toBeTruthy();
});

it("leaves out an own address whichever spelling stands among the guests", async () => {
  open(meeting([guest("mira@lüme.example"), guest("neri@lume.example")]), [mailbox(WIRED)]);
  fireEvent.click(await screen.findByRole("button", { name: "Write to invitees" }));
  expect(await screen.findByText("neri@lume.example")).toBeTruthy();
});

it("leaves out a guest who is no address and keeps the others", async () => {
  open(meeting([guest("not an address"), guest("mira@lüme.example"), guest("neri@lume.example")]), []);
  fireEvent.click(await screen.findByRole("button", { name: "Write to invitees" }));
  expect(await screen.findByText(`${WIRED}, neri@lume.example`)).toBeTruthy();
});
