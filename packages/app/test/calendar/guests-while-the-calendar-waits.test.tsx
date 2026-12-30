/** @vitest-environment jsdom */
/**
 * While a calendar account waits for its sign-in, a meeting on the person's own calendar still offers the letter to
 * its guests; a calendar of somebody else (shared to read, subscribed) keeps mailing its organizer.
 */
import { useContext, type ReactNode } from "react";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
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

const GUESTS = [guest("mira@lume.example"), guest("neri@lume.example")] as const;

function meeting(
  invitees: readonly CalendarEventRecord["invitees"],
  organizer: CalendarEventRecord["organizer"],
) {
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
    organizer,
    myAnswer: null,
    heldBack: false,
    invitees: [...invitees],
    alarms: [],
    cut: false,
    writes: [],
    portableCopy: true,
    updatedAt: UPDATED,
  } satisfies CalendarEventRecord;
}

function open(
  record: CalendarEventRecord,
  connection: Parameters<typeof connectionRecord>[0] = {},
  calendarOver: Parameters<typeof calendarRecord>[0] = {},
) {
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord(connection));
  world.put("calendar", "cal-1", calendarRecord(calendarOver));
  world.put("calendar_event", record.id, record);
  mountReader({
    letters: [],
    open: null,
    host: {
      engine: Object.assign(fakeMail([]).engine, { store: world.engine.store }),
      calendar,
      products: "both",
      wires: { calendar: world.port },
      mailboxes: async () => [],
      places: { ohbox: READER_PLACE, write: WRITE },
      address: fakeAddress("#/cal/week/2026-11-16/e/firing"),
    },
    words: { ...readerWords.en, ...calendarWords.en, ...calmail, ...invitationsEn },
    wrapper: WithMailState,
  });
  return world;
}

/** The card's own action bar; the week surface has a "More" of its own, so the press is scoped to the card. */
function cardBar(): HTMLElement {
  const bar = document.querySelector<HTMLElement>(".cal-event-panel .oh-actionpanel-bar");
  if (bar === null) throw new Error("the card has no action bar yet");
  return bar;
}

/** A view-only card keeps its letter behind the "More" drawer, as the card has always placed it. */
async function press(name: string) {
  const bar = await waitFor(cardBar);
  fireEvent.click(within(bar).getByRole("button", { name: "More" }));
  fireEvent.click(await screen.findByRole("menuitem", { name }));
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("writes to the guests while the account waits for its sign-in", async () => {
  open(meeting(GUESTS, null), { status: "reconnect" });
  await press("Write to invitees");
  expect(await screen.findByText("mira@lume.example, neri@lume.example")).toBeTruthy();
});

it("writes to the guests on a healthy account, as today", async () => {
  open(meeting(GUESTS, null));
  fireEvent.click(await screen.findByRole("button", { name: "Write to invitees" }));
  expect(await screen.findByText("mira@lume.example, neri@lume.example")).toBeTruthy();
});

it("mails the organizer of a calendar shared to read, as today", async () => {
  open(meeting(GUESTS, { address: "host@studio.test", name: null }), {}, { access: "reader" });
  await press("Email organizer");
  expect(await screen.findByText("host@studio.test")).toBeTruthy();
});

it("keeps no press on a subscribed calendar without an organizer, as today", async () => {
  open(meeting(GUESTS, null), {}, { subscribed: true });
  await screen.findAllByText("Kiln check");
  expect(screen.queryByRole("button", { name: "Write to invitees" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Email organizer" })).toBeNull();
});
