/** @vitest-environment jsdom */
/* Two Lunch invitations from the same person on two calendars tell apart by name before either is opened. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import eventEn from "../../messages/event.en.json" with { type: "json" };
import invitationsEn from "../../messages/invitations.en.json" with { type: "json" };
import { InvitationItem } from "../../src/invitations/InvitationItem.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = { ...invitationsEn, ...eventEn, ...calendarEn } as unknown as Messages;
const DAY = "2026-12-25";
const noop = () => {};

function rowOf(id: string, answer: InvitationRow["answer"]): InvitationRow {
  return {
    ref: { event: id, occurrence: null, day: DAY },
    recordId: id,
    updatedAt: "",
    title: "Lunch",
    day: DAY,
    organizer: "Mia",
    calendarId: id,
    answer,
    cancelled: false,
    waiting: null,
    refusal: null,
    refusedWriteId: null,
    viewOnly: true,
    connectionStopped: false,
    when: null,
    place: null,
  } as InvitationRow;
}

function show(calendars: { id: string; name: string; tone: number }[], answer: InvitationRow["answer"]) {
  render(
    <TextProvider locale="en" messages={WORDS} timeZone="UTC">
      {calendars.map((c) => (
        <InvitationItem
          key={c.id}
          row={rowOf(c.id, answer)}
          open={false}
          today={DAY}
          calendar={{ name: c.name, tone: c.tone }}
          onOpen={noop}
          onClose={noop}
          onAnswer={noop}
          onRetry={noop}
          onLetGo={noop}
        />
      ))}
    </TextProvider>,
  );
}

const TWO = [
  { id: "first", name: " Work ", tone: 30 },
  { id: "second", name: "Home", tone: 90 },
];

describe("two closed Lunch rows on different calendars tell apart", () => {
  afterEach(cleanup);

  it("each row names its own calendar before it is opened", () => {
    show(TWO, "none");
    const work = screen.getByRole("button", { name: "Lunch · Fri 25 Dec · Mia · Work" });
    const home = screen.getByRole("button", { name: "Lunch · Fri 25 Dec · Mia · Home" });
    expect(work).not.toBe(home);
  });

  it("an answer given stands in the name too", () => {
    show(TWO, "accepted");
    expect(screen.getByRole("button", { name: "Lunch · Yes · Fri 25 Dec · Mia · Work" })).toBeTruthy();
  });

  it("a blank calendar keeps the old name and adds no aria-label", () => {
    show([{ id: "lone", name: " ", tone: 30 }], "none");
    const row = screen.getByRole("button", { name: "Lunch Fri 25 Dec · Mia" });
    expect(row.getAttribute("aria-label")).toBeNull();
  });
});
