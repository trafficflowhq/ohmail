/** @vitest-environment jsdom */
/** Each guest and room list carries the heading word as its name, so a screen reader can find it. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CalendarInvitee } from "@ohmail/wire";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import { EventInvitees } from "../../src/calendar/EventInvitees.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = calendarEn as unknown as Messages;

const guest: CalendarInvitee = {
  address: "guest.one@people.example.org",
  name: "First guest",
  role: "optional",
  answer: "none",
};
const room: CalendarInvitee = {
  address: "room.one@rooms.example.org",
  name: "First room",
  role: "optional",
  answer: "none",
  resource: true,
};

function toggleButton() {
  render(
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <EventInvitees guests={[guest, room]} organizer={null} confirmed={undefined} />
    </TextProvider>,
  );
  return screen.getByRole("button", { name: "Invitees" });
}

afterEach(cleanup);

describe("the guest and room lists carry their heading as a name", () => {
  it("names the pending list and the room list after their headings", () => {
    fireEvent.click(toggleButton());
    const pending = screen.getByRole("list", { name: "Pending" });
    expect(within(pending).getAllByRole("listitem")).toHaveLength(1);
    expect(pending.textContent).toContain("First guest");
    const rooms = screen.getByRole("list", { name: "Rooms and resources" });
    expect(within(rooms).getAllByRole("listitem")).toHaveLength(1);
    expect(rooms.textContent).toContain("First room");
  });

  it("exposes no list once the button is pressed again", () => {
    const toggle = toggleButton();
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByRole("list")).toHaveLength(0);
  });
});
