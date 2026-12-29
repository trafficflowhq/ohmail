/** @vitest-environment jsdom */
/** One confirmed guest counts once, even when the calendar lists two spellings of its address. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CalendarInvitee } from "@ohmail/wire";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import { EventInvitees } from "../../src/calendar/EventInvitees.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = calendarEn as unknown as Messages;

const upperSpelling: CalendarInvitee = {
  address: "shared@EXAMPLE.ORG",
  name: "First",
  role: "required",
  answer: "accepted",
};
const lowerSpelling: CalendarInvitee = {
  address: "shared@example.org",
  name: "Last",
  role: "required",
  answer: "declined",
};

function recordOf(guests: readonly CalendarInvitee[]) {
  return { uid: "meeting", writes: [], invitees: guests } as unknown as CalendarEventRecord;
}

function cardOf(guests: readonly CalendarInvitee[]) {
  const { container } = render(
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <EventInvitees guests={guests} organizer={null} confirmed={recordOf(guests)} />
    </TextProvider>,
  );
  return { container, toggle: container.querySelector("button.cal-guest-toggle")! };
}

function summaryText(toggle: Element) {
  const id = toggle.getAttribute("aria-describedby");
  expect(id, "the toggle names its summary").not.toBeNull();
  return document.getElementById(id!)!.textContent;
}

function rowsInRegion() {
  const region = screen.getByRole("region", { name: "Invitees" });
  return Array.from(region.querySelectorAll("li.cal-guest-row")).map((li) => li.textContent ?? "");
}

afterEach(cleanup);

describe("two spellings of one guest address", () => {
  it("counts the confirmed guest once, under its last answer", () => {
    const { container, toggle } = cardOf([upperSpelling, lowerSpelling]);
    expect(summaryText(toggle)).toBe("1 no");
    expect(container.querySelectorAll(".cal-guest-faces .cal-guest-face")).toHaveLength(1);
    fireEvent.click(toggle);
    const rows = rowsInRegion();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("Last");
    expect(rows[0]).not.toContain("First");
  });

  it("still counts two guests when the local parts differ", () => {
    const other = { ...lowerSpelling, address: "other@example.org" };
    const { toggle } = cardOf([upperSpelling, other]);
    expect(summaryText(toggle)).toBe("1 yes · 1 no");
    fireEvent.click(toggle);
    const rows = rowsInRegion();
    expect(rows).toHaveLength(2);
    expect(rows.some((text) => text.includes("First"))).toBe(true);
    expect(rows.some((text) => text.includes("Last"))).toBe(true);
  });
});
