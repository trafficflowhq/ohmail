/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { MailStateContext, type MailStateBinding } from "@ohmail/app-logic/mail-state";
import type { CalendarEventRecord, CalendarPort } from "@ohmail/app-logic/calendar";
import calmail from "../../messages/calmail.en.json" with { type: "json" };
import invitationsEn from "../../messages/invitations.en.json" with { type: "json" };
import { calendar } from "../../src/calendar/entry.js";
import { fakeMail, mountReader, WORDS as readerWords } from "../reader/support/mail.js";
import { fakeAddress } from "../support/fake-window.js";
import {
  UPDATED,
  ZURICH,
  calendarRecord,
  connectionRecord,
  mirror,
  WORDS as calendarWords,
} from "../calsetup/world.js";

const organizer = { name: "Front Desk", address: "desk@studio.test" };
const guest = {
  name: "First Guest",
  address: "first.guest@example.test",
  role: "required" as const,
  answer: "accepted" as const,
};

function recurringMeeting(): CalendarEventRecord {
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
    startsAt: "2026-11-16T08:00:00Z",
    endsAt: "2026-11-16T09:00:00Z",
    occurrenceAt: null,
    repeat: { rules: ["FREQ=WEEKLY;COUNT=3"], added: [], excluded: [] },
    busy: true,
    private: false,
    organizer,
    myAnswer: null,
    heldBack: false,
    invitees: [guest],
    alarms: [],
    cut: false,
    writes: [],
    portableCopy: true,
    updatedAt: UPDATED,
    deleteScopes: ["record", "occurrence", "following"] as const,
  };
}

function worldFor(autoSchedule: boolean) {
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord());
  world.put("calendar", "cal-1", calendarRecord({ autoSchedule }));
  world.put("calendar_event", "firing", recurringMeeting());
  return world;
}

type World = ReturnType<typeof mirror>;
type Item = ReturnType<CalendarPort["events"]>[number];
type Over = Partial<Pick<Item, "refusal" | "refusedWriteId" | "refusals">>;

function refuseWrite(world: World, over: Over) {
  const events = world.port.events();
  world.port.events = () => events.map((event) => ({ ...event, ...over }));
}

function countingPort(world: World) {
  const press = vi.fn(async () => ({ key: "done" }));
  world.port.press = press;
  return press;
}

// The account owns the organizer's address: the meeting is one it organized.
const mailboxes = async () => [
  { id: organizer.address, address: organizer.address, addressIsOwn: true, status: "connected" },
];

const mailState = { state: { settled: true, owed: false } } as MailStateBinding;

function WithMailState({ children }: { children: ReactNode }) {
  return <MailStateContext.Provider value={mailState}>{children}</MailStateContext.Provider>;
}

// The series' first occurrence on a Monday, as the week view names it.
const at = String(Date.UTC(2026, 10, 16, 8));

function openCard(world: World) {
  mountReader({
    letters: [],
    open: null,
    host: {
      engine: Object.assign(fakeMail([]).engine, { store: world.engine.store }),
      calendar,
      products: "both",
      wires: { calendar: world.port },
      mailboxes,
      address: fakeAddress(`#/cal/week/2026-11-16/e/firing@${at}`),
    },
    words: { ...readerWords.en, ...calendarWords.en, ...calmail, ...invitationsEn },
    wrapper: WithMailState,
  });
}

afterEach(cleanup);

describe("a guest update the calendar cannot send", () => {
  it("offers only Discard changes when the refused update cannot reach its guests", async () => {
    const world = worldFor(false);
    refuseWrite(world, { refusal: "invitees_unsupported", refusedWriteId: "guest-update" });
    const press = countingPort(world);
    openCard(world);
    const card = within(await screen.findByRole("dialog", { name: "Kiln check" }));
    expect(card.getByText("Not saved")).toBeTruthy();
    expect(card.getByText("This calendar cannot send invitations.")).toBeTruthy();
    const toolbar = within(screen.getByRole("toolbar", { name: "Event actions" }));
    expect(toolbar.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(await card.findByRole("button", { name: "Edit" })).toBeTruthy();
    fireEvent.click(toolbar.getByRole("button", { name: "Discard changes" }));
    expect(press.mock.calls).toEqual([[{ kind: "calendar_write_dismiss", writeId: "guest-update" }]]);
    return act(async () => {});
  });

  it("still offers Try again for an expired update on the same calendar", async () => {
    const world = worldFor(false);
    refuseWrite(world, { refusal: "expired", refusedWriteId: "late-edit" });
    const press = countingPort(world);
    openCard(world);
    await screen.findByRole("dialog", { name: "Kiln check" });
    const toolbar = within(screen.getByRole("toolbar", { name: "Event actions" }));
    const retry = toolbar.getByRole("button", { name: "Try again" });
    expect(toolbar.getAllByRole("button")[0]).toBe(retry);
    fireEvent.click(retry);
    expect(press.mock.calls).toEqual([[{ kind: "calendar_write_retry", writeId: "late-edit" }]]);
    return act(async () => {});
  });

  it("keeps Try again for the old refusal once the calendar can send invitations again", async () => {
    const world = worldFor(true);
    refuseWrite(world, { refusal: "invitees_unsupported", refusedWriteId: "guest-update" });
    openCard(world);
    await screen.findByRole("dialog", { name: "Kiln check" });
    const toolbar = within(screen.getByRole("toolbar", { name: "Event actions" }));
    expect(toolbar.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(toolbar.getByRole("button", { name: "Discard changes" })).toBeTruthy();
  });

  it("does not withhold Try again for a different failed write on the same meeting", async () => {
    const world = worldFor(false);
    refuseWrite(world, {
      refusal: "expired",
      refusedWriteId: "late-edit",
      refusals: [
        { key: "guest-update", word: "invitees_unsupported", writeId: "guest-update", at: UPDATED },
        { key: "late-edit", word: "expired", writeId: "late-edit", at: UPDATED },
      ],
    });
    const press = countingPort(world);
    openCard(world);
    await screen.findByRole("dialog", { name: "Kiln check" });
    const toolbar = within(screen.getByRole("toolbar", { name: "Event actions" }));
    fireEvent.click(toolbar.getByRole("button", { name: "Try again" }));
    expect(press.mock.calls).toEqual([[{ kind: "calendar_write_retry", writeId: "late-edit" }]]);
    return act(async () => {});
  });
});
