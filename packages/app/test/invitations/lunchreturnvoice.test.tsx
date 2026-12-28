/** @vitest-environment jsdom */
/* An open Lunch invitation still carries its calendar in the row's name, so focus returning from details lands on a row that says where it is. */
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

function rowOf(id: string): InvitationRow {
  return {
    ref: { event: id, occurrence: null, day: DAY },
    recordId: id,
    updatedAt: "",
    title: "Lunch",
    day: DAY,
    organizer: "Mia",
    calendarId: id,
    answer: "none",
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

function show(name: string, open: boolean) {
  render(
    <TextProvider locale="en" messages={WORDS} timeZone="UTC">
      <InvitationItem
        row={rowOf("only")}
        open={open}
        today={DAY}
        calendar={{ name, tone: 30 }}
        onOpen={noop}
        onClose={noop}
        onAnswer={noop}
        onRetry={noop}
        onLetGo={noop}
      />
    </TextProvider>,
  );
}

describe("the open invitation keeps its calendar in the row's name", () => {
  afterEach(cleanup);

  it("the expanded row says which calendar it is on", () => {
    show(" Work ", true);
    expect(
      screen.getByRole("button", { name: "Lunch · Fri 25 Dec · Mia · Work", expanded: true }),
    ).toBeTruthy();
    cleanup();
    show("Home", true);
    expect(
      screen.getByRole("button", { name: "Lunch · Fri 25 Dec · Mia · Home", expanded: true }),
    ).toBeTruthy();
  });

  it("the same name stays on the row once it is closed again", () => {
    show("Home", false);
    expect(
      screen.getByRole("button", { name: "Lunch · Fri 25 Dec · Mia · Home", expanded: false }),
    ).toBeTruthy();
  });
});
