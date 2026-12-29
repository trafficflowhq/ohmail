/** @vitest-environment jsdom */
/**
 * A cancelled Lunch and its live replacement share label and description: the open picker menu says so,
 * the cancelled option's name ends in the cancelled word in each language.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { dayShort } from "@ohmail/app-logic/calendar";
import type { InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };
import eventEn from "../../messages/event.en.json" with { type: "json" };
import eventDe from "../../messages/event.de.json" with { type: "json" };
import invitationsEn from "../../messages/invitations.en.json" with { type: "json" };
import invitationsDe from "../../messages/invitations.de.json" with { type: "json" };
import { PhoneInvitation } from "../../src/invitations/PhoneInvitation.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = {
  en: { ...invitationsEn, ...eventEn, ...calendarEn } as unknown as Messages,
  de: { ...invitationsDe, ...eventDe, ...calendarDe } as unknown as Messages,
};
const TODAY = "2026-12-27";
const DAY = "2026-12-28";

function rowOf(recordId: string, event: string, cancelled: boolean): InvitationRow {
  return {
    ref: { event, occurrence: null, day: DAY },
    recordId,
    updatedAt: "",
    title: "Lunch",
    day: DAY,
    organizer: "Lee",
    calendarId: "cal",
    answer: "tentative",
    cancelled,
    waiting: null,
    refusal: null,
    refusedWriteId: null,
    viewOnly: true,
    connectionStopped: false,
    when: null,
    place: null,
  } as InvitationRow;
}

function renderMenu(cancelled: InvitationRow, live: InvitationRow, locale: "en" | "de", messages: Messages) {
  render(
    <TextProvider locale={locale} messages={messages} timeZone="UTC">
      <PhoneInvitation
        groups={{ toAnswer: [], changed: [cancelled], unsupported: [], answered: [live], waiting: 0 }}
        row={live}
        today={TODAY}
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
  fireEvent.click(document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!);
}

describe("the phone picker says when a meeting was cancelled", () => {
  afterEach(cleanup);

  for (const [locale, word] of [
    ["en", "cancelled"],
    ["de", "abgesagt"],
  ] as const) {
    it(`the cancelled option is named as cancelled in ${locale}`, () => {
      const cancelled = rowOf("a", "salad", true);
      const live = rowOf("b", "soup", false);
      renderMenu(cancelled, live, locale, WORDS[locale]);
      const liveName = `Lunch · ${dayShort(DAY, locale, "2026")}`;
      const checked = screen.getByRole("menuitemradio", { name: liveName, description: "Lee" });
      expect(checked.getAttribute("aria-checked")).toBe("true");
      const unchecked = screen.getByRole("menuitemradio", {
        name: new RegExp(`^Lunch · .+ · ${word}$`),
        description: "Lee",
      });
      expect(unchecked.getAttribute("aria-checked")).toBe("false");
      expect(unchecked.textContent).toBe("Lunch");
    });
  }
});
