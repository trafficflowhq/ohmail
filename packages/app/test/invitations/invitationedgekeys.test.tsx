/** @vitest-environment jsdom */
/**
 * At the ends of the invitation list the arrow buttons are turned off, so a keyboard user who steps past the last
 * row must land on a control that still works: the picker. A step in the middle leaves focus on the arrow.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import eventEn from "../../messages/event.en.json" with { type: "json" };
import invitationsEn from "../../messages/invitations.en.json" with { type: "json" };
import { PhoneInvitation } from "../../src/invitations/PhoneInvitation.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = { ...invitationsEn, ...eventEn, ...calendarEn } as unknown as Messages;
const DAY = "2026-12-25";

function rowOf(title: string, recordId: string, event: string): InvitationRow {
  const base = {
    ref: { event, occurrence: null, day: DAY },
    recordId,
    updatedAt: "",
    title,
    day: DAY,
    organizer: "the home calendar",
    calendarId: "cal",
    answer: "tentative",
    cancelled: false,
    waiting: null,
    refusal: null,
    refusedWriteId: null,
    viewOnly: false,
    connectionStopped: false,
    when: null,
    place: null,
  };
  return { ...base } as InvitationRow;
}

function harness(rows: InvitationRow[]) {
  function Wrapper() {
    const [row, setRow] = useState<InvitationRow>(rows[0]);
    const index = rows.indexOf(row);
    return (
      <TextProvider locale="en" messages={WORDS} timeZone="UTC">
        <PhoneInvitation
          groups={{ toAnswer: [], changed: [], unsupported: [], answered: rows, waiting: 0 }}
          row={row}
          today={DAY}
          previous={index > 0}
          next={index < rows.length - 1}
          show={setRow}
          close={() => {}}
          calendar={null}
          answer={() => {}}
          openLetter={() => {}}
          retry={() => {}}
          letGo={() => {}}
          onKeys={() => {}}
        />
      </TextProvider>
    );
  }
  render(<Wrapper />);
}

describe("keyboard focus stays on a usable control at the ends of the invitations", () => {
  afterEach(cleanup);

  it("stepping past the last row lands the keyboard on the picker", () => {
    harness([rowOf("Lunch", "first", "supper"), rowOf("Tea", "second", "brunch")]);
    const next = screen.getByRole("button", { name: "The next" });
    next.focus();
    fireEvent.click(next);
    expect(screen.getByRole("heading", { name: "Tea" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Answered · 2 of 2" }));
    const before = screen.getByRole("button", { name: "The one before" });
    before.focus();
    fireEvent.click(before);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Answered · 1 of 2" }));
  });

  it("a step with room to go on leaves focus on the arrow", () => {
    harness([
      rowOf("Lunch", "first", "supper"),
      rowOf("Tea", "second", "brunch"),
      rowOf("Supper", "third", "dinner"),
    ]);
    const next = screen.getByRole("button", { name: "The next" });
    next.focus();
    fireEvent.click(next);
    expect(screen.getByRole("heading", { name: "Tea" })).toBeTruthy();
    expect(document.activeElement).toBe(next);
    expect((document.activeElement as HTMLButtonElement).disabled).toBe(false);
  });
});
