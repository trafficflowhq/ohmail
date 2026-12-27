/** @vitest-environment jsdom */
/* When the inline details close, the keyboard goes back to the invitation row that opened them. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import eventEn from "../../messages/event.en.json" with { type: "json" };
import invitationsEn from "../../messages/invitations.en.json" with { type: "json" };
import { InvitationItem } from "../../src/invitations/InvitationItem.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = { ...invitationsEn, ...eventEn, ...calendarEn } as unknown as Messages;
const DAY = "2026-12-25";
function rowOf(): InvitationRow {
  return {
    ref: { event: "lunch", occurrence: null, day: DAY },
    recordId: "a",
    updatedAt: "",
    title: "Lunch",
    day: DAY,
    organizer: "",
    calendarId: "cal",
    answer: "none",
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

function Wrapper(props: { onOpen: () => void; onClose: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <InvitationItem
      row={rowOf()}
      open={open}
      today={DAY}
      calendar={{ name: "Work", tone: 243 }}
      onOpen={props.onOpen}
      onClose={() => {
        props.onClose();
        setOpen(false);
      }}
      onAnswer={() => {}}
      onRetry={() => {}}
      onLetGo={() => {}}
    />
  );
}

function mount() {
  const onOpen = vi.fn();
  const onClose = vi.fn();
  render(
    <TextProvider locale="en" messages={WORDS} timeZone="UTC">
      <Wrapper onOpen={onOpen} onClose={onClose} />
    </TextProvider>,
  );
  return { onOpen, onClose };
}

function checkAfterClose(onClose: ReturnType<typeof vi.fn>) {
  expect(screen.queryByRole("dialog")).toBeNull();
  const row = screen.getByRole("button", { name: /Lunch/ });
  expect(document.activeElement).toBe(row);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(row.getAttribute("aria-expanded")).toBe("false");
}

describe("closing the inline details returns the keyboard to the row", () => {
  afterEach(cleanup);

  it("Escape on the Close button leaves the keyboard on the row", () => {
    const { onClose } = mount();
    const close = within(screen.getByRole("dialog")).getByRole("button", { name: /Close/ });
    close.focus();
    fireEvent.keyDown(close, { key: "Escape" });
    checkAfterClose(onClose);
  });

  it("clicking the focused Close button leaves the keyboard on the row", () => {
    const { onClose } = mount();
    const close = within(screen.getByRole("dialog")).getByRole("button", { name: /Close/ });
    close.focus();
    fireEvent.click(close);
    checkAfterClose(onClose);
  });

  it("opening the row still calls onOpen once", () => {
    const { onOpen } = mount();
    fireEvent.click(screen.getByRole("button", { name: /Lunch/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
