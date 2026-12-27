/** @vitest-environment jsdom */
/** People without an answer are named in the collapsed button's description. */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CalendarInvitee } from "@ohmail/wire";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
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
const firstGuest: CalendarInvitee = {
  address: "guest.one@people.example.org",
  name: "First guest",
  role: "required",
  answer: "none",
};
const secondGuest: CalendarInvitee = {
  address: "guest.two@people.example.org",
  name: "Second guest",
  role: "required",
  answer: "none",
};
const lastGuest: CalendarInvitee = {
  address: "guest.three@people.example.org",
  name: "Third guest",
  role: "optional",
  answer: "none",
};

function recordOf(guests: readonly CalendarInvitee[]) {
  return { uid: "meeting", writes: [], invitees: guests } as unknown as CalendarEventRecord;
}

function toggleOf(guests: readonly CalendarInvitee[], confirmed: CalendarEventRecord | undefined) {
  const { container } = render(
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <EventInvitees guests={guests} organizer={null} confirmed={confirmed} />
    </TextProvider>,
  );
  return container.querySelector("button.cal-guest-toggle")!;
}

function descriptionOf(toggle: Element) {
  const id = toggle.getAttribute("aria-describedby");
  expect(id, "the toggle names its description").not.toBeNull();
  return document.getElementById(id!)!.textContent;
}

afterEach(cleanup);

describe("pending guests in the collapsed description", () => {
  it("names the two people still pending beside a booked room", () => {
    const toggle = toggleOf([firstGuest, secondGuest, room], undefined);
    expect(descriptionOf(toggle)).toBe("2 Pending");
  });

  it("adds pending after the other counts and keeps the visible note", () => {
    const toggle = toggleOf([firstGuest, lastGuest], undefined);
    expect(descriptionOf(toggle)).toBe("1 optional · 2 Pending");
    expect(toggle.textContent).toContain("1 optional");
  });

  it("says only the answers when nobody is pending", () => {
    const toggle = toggleOf([firstGuest], recordOf([firstGuest]));
    expect(descriptionOf(toggle)).toBe("1 no answer");
  });
});
