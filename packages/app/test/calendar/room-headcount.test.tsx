/** @vitest-environment jsdom */
/** A booked room is not a guest: it never joins the optional count in the collapsed summary. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CalendarInvitee } from "@ohmail/wire";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import { EventInvitees } from "../../src/calendar/EventInvitees.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = calendarEn as unknown as Messages;

const room: CalendarInvitee = {
  address: "room.one@rooms.example.org",
  name: "First room",
  role: "optional",
  answer: "none",
  resource: true,
};
const person: CalendarInvitee = {
  address: "guest.one@people.example.org",
  name: "First guest",
  role: "optional",
  answer: "none",
};

function toggleOf(guests: readonly CalendarInvitee[]) {
  const { container } = render(
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <EventInvitees guests={guests} organizer={null} confirmed={undefined} />
    </TextProvider>,
  );
  return container.querySelector("button.cal-guest-toggle")!;
}

function summaryText(toggle: Element) {
  const id = toggle.getAttribute("aria-describedby");
  expect(id, "the toggle names its summary").not.toBeNull();
  return document.getElementById(id!)!.textContent;
}

afterEach(cleanup);

describe("the optional count and the booked room", () => {
  it("says nothing optional when only a room is booked", () => {
    const toggle = toggleOf([room]);
    expect(toggle.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText(/optional/)).toBeNull();
  });

  it("counts the person alone when the room stands beside them", () => {
    const summary = summaryText(toggleOf([room, person]));
    expect(summary).toContain("1 optional");
    expect(summary).not.toContain("2 optional");
  });

  it("counts the person when the room is gone", () => {
    expect(summaryText(toggleOf([person]))).toContain("1 optional");
  });
});
