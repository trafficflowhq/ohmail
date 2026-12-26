/** @vitest-environment jsdom */
/**
 * When the phone names the whole list, the position counts inside the named group and against that group's size,
 * not the flat list. The unsupported group is announced under the title.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import eventEn from "../../messages/event.en.json" with { type: "json" };
import invitationsEn from "../../messages/invitations.en.json" with { type: "json" };
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };
import eventDe from "../../messages/event.de.json" with { type: "json" };
import invitationsDe from "../../messages/invitations.de.json" with { type: "json" };
import { PhoneInvitation } from "../../src/invitations/PhoneInvitation.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = { ...invitationsEn, ...eventEn, ...calendarEn } as unknown as Messages;
const WORDS_DE = { ...invitationsDe, ...eventDe, ...calendarDe } as unknown as Messages;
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

function makeGroups() {
  return {
    toAnswer: [rowOf({ recordId: "a", title: "First" })],
    changed: [],
    unsupported: [rowOf({ recordId: "b", title: "Second", viewOnly: true, repliesUnsupported: true })],
    answered: [rowOf({ recordId: "c", title: "Third", answer: "accepted" })],
    waiting: 0,
  };
}

function picker(id: string, locale: "en" | "de") {
  const groups = makeGroups();
  const pool: InvitationRow[] = [...groups.toAnswer, ...groups.unsupported, ...groups.answered];
  const row = pool.find((item) => item.recordId === id) as InvitationRow;
  render(
    <TextProvider locale={locale} messages={locale === "en" ? WORDS : WORDS_DE} timeZone="UTC">
      <PhoneInvitation
        groups={groups}
        row={row}
        today={DAY}
        previous={true}
        next={true}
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
  return screen.getByRole("button", { name: /·/ });
}

describe("the phone names the whole list", () => {
  afterEach(cleanup);

  it("an unsupported invitation counts in the whole list", () => {
    const button = picker("b", "en");
    expect(button.textContent).toBe("Invitations · 2 of 3");
    cleanup();
    const buttonDe = picker("b", "de");
    expect(buttonDe.textContent).toBe("Einladungen · 2 von 3");
  });

  it("an answered invitation counts in its own group", () => {
    const button = picker("c", "en");
    expect(button.textContent).toBe("Answered · 1 of 1");
    cleanup();
    const buttonDe = picker("c", "de");
    expect(buttonDe.textContent).toBe("Beantwortet · 1 von 1");
  });
});
