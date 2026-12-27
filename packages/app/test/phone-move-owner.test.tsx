/** @vitest-environment jsdom */
/**
 * The move control on the phone invitation belongs to the displayed occurrence: when another invitation
 * replaces the row on screen, the open menu closes and no button of the old one fires.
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

function rowOf(over: Partial<InvitationRow> = {}): InvitationRow {
  const base = {
    ref: { event: "supper", occurrence: null, day: DAY },
    recordId: "a",
    updatedAt: "",
    title: "Lunch",
    day: DAY,
    organizer: "Lee",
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
  return { ...base, ...over } as InvitationRow;
}

function moveWith(pick: (id: string, anchor: HTMLButtonElement) => void) {
  return { label: "Move to another calendar", destinations: [{ id: "h", name: "Home" }], pick };
}

function viewOf(row: InvitationRow, pick: (id: string, anchor: HTMLButtonElement) => void) {
  return (
    <TextProvider locale="en" messages={WORDS} timeZone="UTC">
      <PhoneInvitation
        groups={{ toAnswer: [], changed: [], unsupported: [], answered: [row], waiting: 0 }}
        row={row}
        compact={{ tags: [], move: moveWith(pick) }}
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

describe("the phone move menu belongs to the displayed invitation", () => {
  afterEach(cleanup);

  it("a replaced row takes its menu down: trigger closed, no destination, no pick", () => {
    const first = vi.fn();
    const second = vi.fn();
    const view = render(viewOf(rowOf(), first));
    screen.getByRole("button", { name: "Work · Move to another calendar" }).click();
    view.rerender(
      viewOf(rowOf({ recordId: "b", ref: { event: "supper-b", occurrence: null, day: DAY } }), second),
    );
    const trigger = screen.getByRole("button", { name: "Work · Move to another calendar" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('[role="menuitem"]')).toBeNull();
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
  });

  it("the same occurrence keeps its open menu and the fresh pick fires", () => {
    const first = vi.fn();
    const fresh = vi.fn();
    const view = render(viewOf(rowOf(), first));
    screen.getByRole("button", { name: "Work · Move to another calendar" }).click();
    view.rerender(viewOf(rowOf({ title: "Supper" }), fresh));
    const home = screen.getByRole("menuitem", { name: "Home" });
    home.click();
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(fresh.mock.calls[0]?.[0]).toBe("h");
    expect(fresh.mock.calls[0]?.[1]).toBeInstanceOf(HTMLButtonElement);
    expect(first).not.toHaveBeenCalled();
  });
});
