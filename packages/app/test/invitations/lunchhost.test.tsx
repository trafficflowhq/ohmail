/** @vitest-environment jsdom */
/**
 * Two Lunch invitations on the same day, each from another host: the phone picker menu tells the
 * menuitemradios apart by the host, spoken as their description.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
const DAY = "2026-12-28";
const NAME = `Lunch · ${dayShort(DAY, "en", "2026")}`;

function rowOf(recordId: string, event: string, organizer: string): InvitationRow {
  return {
    ref: { event, occurrence: null, day: DAY },
    recordId,
    updatedAt: "",
    title: "Lunch",
    day: DAY,
    organizer,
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

describe("the phone picker tells same-day Lunch invitations apart by the host", () => {
  afterEach(cleanup);

  it("each row is named by its date and described by its host", () => {
    const a = rowOf("a", "salad", "Lee");
    const b = rowOf("b", "soup", "Pat");
    renderMenu(a, b, () => {});
    const lee = screen.getByRole("menuitemradio", { name: NAME, description: "Lee" });
    const pat = screen.getByRole("menuitemradio", { name: NAME, description: "Pat" });
    expect(lee.textContent).toBe("Lunch");
    expect(pat.textContent).toBe("Lunch");
  });

  it("picking the host's row shows that row", () => {
    const a = rowOf("a", "salad", "Lee");
    const b = rowOf("b", "soup", "Pat");
    const show = vi.fn();
    renderMenu(a, b, show);
    fireEvent.click(screen.getByRole("menuitemradio", { name: NAME, description: "Pat" }));
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(b);
  });

  it("a row with no host keeps its date name and carries no description", () => {
    const a = rowOf("a", "salad", "Lee");
    const b = rowOf("b", "soup", "");
    renderMenu(a, b, () => {});
    const rows = screen.getAllByRole("menuitemradio", { name: NAME });
    expect(rows).toHaveLength(2);
    expect(rows[1].textContent).toBe("Lunch");
    expect(rows[1].getAttribute("aria-describedby")).toBeNull();
  });
});
