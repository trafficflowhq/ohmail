/** @vitest-environment jsdom */
/**
 * With a move action, the button on the phone invitation names the current calendar beside the move word, so its
 * accessible name says where the event is now and what a press can do. Without one, the calendar name stays plain text.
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

function renderOf(compact: Parameters<typeof PhoneInvitation>[0]["compact"]) {
  const row = rowOf();
  render(
    <TextProvider locale="en" messages={WORDS} timeZone="UTC">
      <PhoneInvitation
        groups={{ toAnswer: [], changed: [], unsupported: [], answered: [row], waiting: 0 }}
        row={row}
        compact={compact}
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
    </TextProvider>,
  );
}

describe("the phone invitation names the current calendar on the move button", () => {
  afterEach(cleanup);

  it("with a move, the button reads Work · Move to another calendar", () => {
    renderOf({
      tags: [],
      move: { label: "Move to another calendar", destinations: [{ id: "h", name: "Home" }], pick: vi.fn() },
    });
    const button = screen.getByRole("button", { name: "Work · Move to another calendar" });
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.textContent).toContain("Work");
  });

  it("without a move, the calendar name stays plain text", () => {
    renderOf(undefined);
    const name = screen.getByText("Work");
    expect(name.closest("button")).toBeNull();
  });
});
