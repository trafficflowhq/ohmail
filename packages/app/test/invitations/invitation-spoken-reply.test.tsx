/** @vitest-environment jsdom */
/**
 * A read-only or letter invitation has no answer buttons, so its heading speaks the recorded answer: a description
 * naming it. An editable invitation keeps the buttons that already do.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import eventEn from "../../messages/event.en.json" with { type: "json" };
import invitationsEn from "../../messages/invitations.en.json" with { type: "json" };
import { PhoneInvitation } from "../../src/invitations/PhoneInvitation.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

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

function headingOf(row: InvitationRow) {
  render(
    <TextProvider locale="en" messages={WORDS} timeZone="UTC">
      <PhoneInvitation
        groups={{ toAnswer: [], changed: [], unsupported: [], answered: [row], waiting: 0 }}
        row={row}
        today={DAY}
        previous={false}
        next={false}
        show={() => {}}
        close={() => {}}
        calendar={null}
        answer={() => {}}
        openLetter={() => {}}
        retry={() => {}}
        letGo={() => {}}
        onKeys={() => {}}
      />
    </TextProvider>,
  );
  return screen.getByRole("heading", { name: "Lunch" });
}

describe("the invitation heading speaks the recorded answer", () => {
  afterEach(cleanup);

  it("a view-only tentative invitation says Answer · Maybe", () => {
    const heading = headingOf(rowOf({ viewOnly: true }));
    expect(heading.getAttribute("aria-description")).toBe("Answer · Maybe");
  });

  it("a letter invitation with an accepted answer says Answer · Yes", () => {
    const heading = headingOf(rowOf({ answer: "accepted", letter: "l" }));
    expect(heading.getAttribute("aria-description")).toBe("Answer · Yes");
  });

  it("an editable tentative invitation keeps its plain heading and the pressed Maybe button", () => {
    const heading = headingOf(rowOf());
    expect(heading.hasAttribute("aria-description")).toBe(false);
    expect(screen.getByRole("button", { name: "Maybe" }).getAttribute("aria-pressed")).toBe("true");
  });
});
