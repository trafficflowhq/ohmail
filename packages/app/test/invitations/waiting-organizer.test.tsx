/** @vitest-environment jsdom */
/* A waiting reply on a live invitation names its organizer in the row's spoken name, not just the state. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import eventEn from "../../messages/event.en.json" with { type: "json" };
import invitationsEn from "../../messages/invitations.en.json" with { type: "json" };
import { InvitationItem } from "../../src/invitations/InvitationItem.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = { ...invitationsEn, ...eventEn, ...calendarEn } as unknown as Messages;
const DAY = "2026-12-25";
const noop = () => {};

function rowOf(over: Partial<InvitationRow>): InvitationRow {
  return {
    ref: { event: "one", occurrence: null, day: DAY },
    recordId: "one",
    updatedAt: "",
    title: "Lunch",
    day: DAY,
    organizer: "Mia",
    calendarId: "one",
    answer: "accepted",
    cancelled: false,
    waiting: "provider",
    refusal: null,
    refusedWriteId: null,
    viewOnly: false,
    connectionStopped: false,
    when: null,
    place: null,
    ...over,
  } as InvitationRow;
}

function show(row: InvitationRow) {
  render(
    <TextProvider locale="en" messages={WORDS} timeZone="UTC">
      <InvitationItem
        row={row}
        open={false}
        today={DAY}
        calendar={{ name: "Work", tone: 30 }}
        onOpen={noop}
        onClose={noop}
        onAnswer={noop}
        onRetry={noop}
        onLetGo={noop}
      />
    </TextProvider>,
  );
}

describe("a waiting invitation names its organizer while the answer is unconfirmed", () => {
  afterEach(cleanup);

  it("names each waiting organizer in the spoken name", () => {
    show(rowOf({}));
    expect(
      screen.getByRole("button", { name: "Lunch · Yes · Fri 25 Dec · Mia · Waiting · Work" }),
    ).toBeTruthy();
    cleanup();
    show(rowOf({ organizer: "Lee", recordId: "two", calendarId: "two" }));
    expect(
      screen.getByRole("button", { name: "Lunch · Yes · Fri 25 Dec · Lee · Waiting · Work" }),
    ).toBeTruthy();
  });

  it("keeps the visible second line to the time and the waiting state", () => {
    show(rowOf({}));
    expect(
      screen.getByRole("button", { name: "Lunch · Yes · Fri 25 Dec · Mia · Waiting · Work" }).textContent,
    ).toContain("Fri 25 Dec · Waiting");
  });

  it("names the organizer with the unconfirmed reply too", () => {
    show(rowOf({ replyUnconfirmed: true }));
    expect(
      screen.getByRole("button", { name: "Lunch · Yes · Fri 25 Dec · Mia · Reply unconfirmed · Work" }),
    ).toBeTruthy();
  });

  it("adds nothing when there is no waiting and no flag", () => {
    show(rowOf({ waiting: null }));
    expect(screen.getByRole("button", { name: "Lunch · Yes · Fri 25 Dec · Mia · Work" })).toBeTruthy();
  });
});
