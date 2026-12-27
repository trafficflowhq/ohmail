/** @vitest-environment jsdom */
/**
 * Two Lunch invitations on different days: the phone picker menu names each by its date, so the two
 * menuitemradios no longer carry the same spoken name.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dayShort } from "@ohmail/app-logic/calendar";
import type { InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import eventEn from "../../messages/event.en.json" with { type: "json" };
import invitationsEn from "../../messages/invitations.en.json" with { type: "json" };
import { PhoneInvitation } from "../../src/invitations/PhoneInvitation.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = { ...invitationsEn, ...eventEn, ...calendarEn } as unknown as Messages;
const TODAY = "2026-12-27";

function rowOf(recordId: string, event: string, day: string): InvitationRow {
  return {
    ref: { event, occurrence: null, day },
    recordId,
    updatedAt: "",
    title: "Lunch",
    day,
    organizer: "Lee",
    calendarId: "cal",
    answer: "tentative",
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

function renderMenu(a: InvitationRow, b: InvitationRow, show: (row: InvitationRow) => void) {
  render(
    <TextProvider locale="en" messages={WORDS} timeZone="UTC">
      <PhoneInvitation
        groups={{ toAnswer: [], changed: [], unsupported: [], answered: [a, b], waiting: 0 }}
        row={a}
        today={TODAY}
        previous={false}
        next={false}
        show={show}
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

describe("the phone picker names each Lunch by its day", () => {
  afterEach(cleanup);

  it("two Lunch rows speak their dates, only the chosen one checked", () => {
    const a = rowOf("a", "salad", "2026-12-27");
    const b = rowOf("b", "soup", "2026-12-28");
    renderMenu(a, b, () => {});
    const first = screen.getByRole("menuitemradio", {
      name: `Lunch · ${dayShort("2026-12-27", "en", "2026")}`,
    });
    const second = screen.getByRole("menuitemradio", {
      name: `Lunch · ${dayShort("2026-12-28", "en", "2026")}`,
    });
    expect(first.textContent).toBe("Lunch");
    expect(second.textContent).toBe("Lunch");
    expect(first.getAttribute("aria-checked")).toBe("true");
    expect(second.getAttribute("aria-checked")).toBe("false");
  });

  it("picking the other day shows that row", () => {
    const a = rowOf("a", "salad", "2026-12-27");
    const b = rowOf("b", "soup", "2026-12-28");
    const show = vi.fn();
    renderMenu(a, b, show);
    fireEvent.click(
      screen.getByRole("menuitemradio", { name: `Lunch · ${dayShort("2026-12-28", "en", "2026")}` }),
    );
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(b);
  });
});
