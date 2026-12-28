/** @vitest-environment jsdom */
/**
 * Removing the move option and restoring it for the same occurrence leaves the phone invitation menu
 * closed: no destination shows without a press and the trigger reports closed.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import calendarEn from "../messages/calendar.en.json" with { type: "json" };
import eventEn from "../messages/event.en.json" with { type: "json" };
import invitationsEn from "../messages/invitations.en.json" with { type: "json" };
import { PhoneInvitation } from "../src/invitations/PhoneInvitation.js";
import { TextProvider, type Messages } from "../src/text/index.js";

const WORDS = { ...invitationsEn, ...eventEn, ...calendarEn } as unknown as Messages;
const DAY = "2026-12-25";

function rowOf(): InvitationRow {
  return {
    ref: { event: "supper", occurrence: null, day: DAY },
    recordId: "a",
    updatedAt: "",
    title: "Lunch",
    day: DAY,
    organizer: "A guest",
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
  } as InvitationRow;
}

function moveWith(pick: (id: string, anchor: HTMLButtonElement) => void) {
  return { label: "Move to another calendar", destinations: [{ id: "h", name: "Home" }], pick };
}

function viewOf(pick: (id: string, anchor: HTMLButtonElement) => void, available: boolean) {
  return (
    <TextProvider locale="en" messages={WORDS} timeZone="UTC">
      <PhoneInvitation
        groups={{ toAnswer: [], changed: [], unsupported: [], answered: [rowOf()], waiting: 0 }}
        row={rowOf()}
        compact={available ? { tags: [], move: moveWith(pick) } : { tags: [] }}
        today={DAY}
        previous={false}
        next={false}
        show={() => {}}
        close={() => {}}
        calendar={{ name: "Work", tone: null }}
        answer={() => {}}
        openLetter={() => {}}
        retry={() => {}}
        letGo={() => {}}
        onKeys={() => {}}
      />
    </TextProvider>
  );
}

describe("the phone move menu stays closed across a removed and restored move option", () => {
  afterEach(cleanup);

  it("restoring the move option leaves the trigger closed with no destination and no pick", () => {
    const pick = vi.fn();
    const view = render(viewOf(pick, true));
    screen.getByRole("button", { name: "Work · Move to another calendar" }).click();
    view.rerender(viewOf(pick, true));
    screen.getByRole("menuitem", { name: "Home" });
    view.rerender(viewOf(pick, false));
    expect(screen.getByText("Work")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Move to another calendar" })).toBeNull();
    view.rerender(viewOf(pick, true));
    const trigger = screen.getByRole("button", { name: "Work · Move to another calendar" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('[role="menuitem"]')).toBeNull();
    expect(pick).not.toHaveBeenCalled();
  });

  it("the restored trigger opens Home again and a fresh move object keeps it open", () => {
    const first = vi.fn();
    const view = render(viewOf(first, true));
    screen.getByRole("button", { name: "Work · Move to another calendar" }).click();
    view.rerender(viewOf(first, false));
    view.rerender(viewOf(first, true));
    screen.getByRole("button", { name: "Work · Move to another calendar" }).click();
    view.rerender(viewOf(first, true));
    screen.getByRole("menuitem", { name: "Home" });
    const second = vi.fn();
    view.rerender(viewOf(second, true));
    expect(screen.getByRole("menuitem", { name: "Home" })).toBeTruthy();
    expect(first).not.toHaveBeenCalled();
  });
});
