/** @vitest-environment jsdom */
/** A delegated guest counts on its own, beside the guests with no answer. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CalendarInvitee } from "@ohmail/wire";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import { EventInvitees } from "../../src/calendar/EventInvitees.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = calendarEn as unknown as Messages;

const delegator: CalendarInvitee = {
  address: "guest.one@people.example.org",
  name: "First guest",
  role: "required",
  answer: "delegated",
};
const silent: CalendarInvitee = {
  address: "guest.two@people.example.org",
  name: "Second guest",
  role: "required",
  answer: "none",
};

function recordOf(guests: readonly CalendarInvitee[]) {
  return { uid: "meeting", writes: [], invitees: guests } as unknown as CalendarEventRecord;
}

function toggleOf(guests: readonly CalendarInvitee[]) {
  const { container } = render(
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <EventInvitees guests={guests} organizer={null} confirmed={recordOf(guests)} />
    </TextProvider>,
  );
  return container.querySelector("button.cal-guest-toggle")!;
}

function summaryText(toggle: Element) {
  const id = toggle.getAttribute("aria-describedby");
  expect(id, "the toggle names its summary").not.toBeNull();
  return document.getElementById(id!)!.textContent;
}

function headingsInRegion() {
  const region = screen.getByRole("region", { name: "Invitees" });
  return Array.from(region.querySelectorAll("h2, h3, h4, h5, h6")).map((h) => h.textContent);
}

afterEach(cleanup);

describe("a delegated guest counts apart", () => {
  it("lists one no answer and one delegated in the summary", () => {
    const toggle = toggleOf([delegator, silent]);
    expect(summaryText(toggle)).toBe("1 no answer · 1 delegated");
    fireEvent.click(toggle);
    expect(headingsInRegion()).toEqual(["no answer1", "delegated1"]);
    const region = screen.getByRole("region", { name: "Invitees" });
    const sections = Array.from(region.querySelectorAll("section"));
    expect(sections[0].textContent).toContain("Second guest");
    expect(sections[1].textContent).toContain("First guest");
  });

  it("still says two no answer when nobody is delegated", () => {
    const toggle = toggleOf([
      { ...delegator, answer: "none" },
      { ...silent, answer: "none" },
    ]);
    expect(summaryText(toggle)).toBe("2 no answer");
  });
});
