/** @vitest-environment jsdom */
/** Each pending guest row must say whether that guest is optional, not just the summary. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CalendarInvitee } from "@ohmail/wire";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import { EventInvitees } from "../../src/calendar/EventInvitees.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = calendarEn as unknown as Messages;

const first: CalendarInvitee = {
  address: "guest.first@people.example.org",
  name: "First guest",
  role: "optional",
  answer: "none",
};
const second: CalendarInvitee = {
  address: "guest.second@people.example.org",
  name: "Second guest",
  role: "required",
  answer: "none",
};
const room: CalendarInvitee = {
  address: "room.one@rooms.example.org",
  name: "First room",
  role: "optional",
  answer: "none",
  resource: true,
};

function openRegion(guests: readonly CalendarInvitee[]) {
  const { container } = render(
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <EventInvitees guests={guests} organizer={null} confirmed={undefined} />
    </TextProvider>,
  );
  fireEvent.click(container.querySelector<HTMLButtonElement>("button.cal-guest-toggle")!);
  return screen.getByRole("region", { name: /invitees/i });
}

function rowsOf(region: HTMLElement) {
  return within(region).getAllByRole("listitem");
}

afterEach(cleanup);

describe("the optional word on each guest row", () => {
  it("marks the person it stands beside, and follows the role when it swaps", () => {
    const region = openRegion([first, second]);
    const [one, two] = rowsOf(region);
    expect(within(one).getByText("First guest")).toBeDefined();
    expect(within(one).getByText("optional")).toBeDefined();
    expect(within(two).queryByText("optional")).toBeNull();
    cleanup();

    const swapped = openRegion([second, first]);
    const [head, tail] = rowsOf(swapped);
    expect(within(head).queryByText("optional")).toBeNull();
    expect(within(tail).getByText("optional")).toBeDefined();
  });

  it("leaves a booked room without the word, and the count stays as before", () => {
    const region = openRegion([first, room]);
    const rows = rowsOf(region);
    const roomRow = rows.find((row) => within(row).queryByText("First room"));
    expect(roomRow, "the room is listed").toBeDefined();
    expect(within(roomRow!).queryByText("optional")).toBeNull();
    const toggle = document.querySelector("button.cal-guest-toggle")!;
    const summary = document.getElementById(toggle.getAttribute("aria-describedby")!)!.textContent;
    expect(summary).toContain("1 optional");
  });
});
