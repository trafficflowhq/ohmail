/** @vitest-environment jsdom */
/* A cancelled Lunch invitation keeps both what a reader sees (struck through) and the waiting or unconfirmed state. */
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
    ref: { event: "withdrawn", occurrence: null, day: DAY },
    recordId: "withdrawn",
    updatedAt: "",
    title: "Lunch",
    day: DAY,
    organizer: "Mia",
    calendarId: "withdrawn",
    answer: "none",
    cancelled: true,
    waiting: null,
    refusal: null,
    refusedWriteId: null,
    viewOnly: true,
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
        calendar={{ name: " Work ", tone: 30 }}
        onOpen={noop}
        onClose={noop}
        onAnswer={noop}
        onRetry={noop}
        onLetGo={noop}
      />
    </TextProvider>,
  );
}

describe("a cancelled invitation still says why the reply is not settled", () => {
  afterEach(cleanup);

  it("names the waiting beside the cancellation", () => {
    show(rowOf({ waiting: "provider" }));
    expect(
      screen.getByRole("button", { name: "Lunch · Fri 25 Dec · cancelled · Waiting · Work" }),
    ).toBeTruthy();
  });

  it("names the unconfirmed reply beside the cancellation", () => {
    show(rowOf({ replyUnconfirmed: true }));
    expect(
      screen.getByRole("button", { name: "Lunch · Fri 25 Dec · cancelled · Reply unconfirmed · Work" }),
    ).toBeTruthy();
  });

  it("adds nothing when the reply is settled", () => {
    show(rowOf({}));
    expect(screen.getAllByRole("button", { name: "Lunch · Fri 25 Dec · cancelled · Work" })).toHaveLength(1);
  });
});
