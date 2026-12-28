/** @vitest-environment jsdom */
/** The menu must not stand over zero items, the picker stays off, and the lost keyboard focus lands on Close. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import eventEn from "../../messages/event.en.json" with { type: "json" };
import invitationsEn from "../../messages/invitations.en.json" with { type: "json" };
import { PhoneInvitation } from "../../src/invitations/PhoneInvitation.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = { ...invitationsEn, ...eventEn, ...calendarEn } as unknown as Messages;
const DAY = "2026-12-25";
let touchStyle: HTMLStyleElement | null = null;

function rowOf(title: string, recordId: string): InvitationRow {
  return {
    ref: { event: "supper", occurrence: null, day: DAY },
    recordId,
    title,
    organizer: "",
    day: DAY,
    answer: "tentative",
    cancelled: false,
    when: null,
  } as InvitationRow;
}

function view(rows: InvitationRow[]) {
  return (
    <TextProvider locale="en" messages={WORDS} timeZone="UTC">
      <PhoneInvitation
        groups={{ toAnswer: [], changed: [], unsupported: [], answered: rows, waiting: 0 }}
        row={undefined}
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
    </TextProvider>
  );
}

function sayTouch() {
  touchStyle = document.createElement("style");
  touchStyle.textContent = "* { --oh-touch: 1 }";
  document.head.append(touchStyle);
}

afterEach(() => {
  touchStyle?.remove();
  touchStyle = null;
  cleanup();
});

describe("the invitation picker when its last meeting goes away", () => {
  it("on touch the menu closes with the meeting and the picker stays off even when it returns", () => {
    sayTouch();
    const lunch = rowOf("Lunch", "first");
    const ui = render(view([lunch]));
    fireEvent.click(screen.getByRole("button", { name: "Invitations" }));
    expect(screen.getByRole("menu")).toBeTruthy();
    ui.rerender(view([]));
    expect(screen.queryByRole("menu")).toBeNull();
    const picker = screen.getByRole("button", { name: "Invitations" });
    expect(picker.getAttribute("aria-expanded")).toBe("false");
    expect((picker as HTMLButtonElement).disabled).toBe(true);
    ui.rerender(view([lunch]));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("on the keyboard the lost focus lands on Close when the menu loses its items", () => {
    const lunch = rowOf("Lunch", "first");
    const ui = render(view([lunch]));
    fireEvent.click(screen.getByRole("button", { name: "Invitations" }));
    expect(screen.getByRole("menu").contains(document.activeElement)).toBe(true);
    ui.rerender(view([]));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
  });

  it("control: with the meeting present Escape from a menu item returns to the picker", () => {
    const lunch = rowOf("Lunch", "first");
    render(view([lunch]));
    fireEvent.click(screen.getByRole("button", { name: "Invitations" }));
    const item = screen.getByRole("menuitemradio", { name: /Lunch/ });
    item.focus();
    fireEvent.keyDown(item, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Invitations" }));
  });
});
