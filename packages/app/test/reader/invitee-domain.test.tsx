/** @vitest-environment jsdom */
/** The guest address on a letter and its calendar entry must read with the decoded domain. */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { CalendarInvitee } from "@ohmail/wire";
import { EventInvitees } from "../../src/calendar/EventInvitees.js";
import { InvitationGuests } from "../../src/reader/InvitationGuests.js";
import { TextProvider } from "../../src/text/index.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import readerEn from "../../messages/reader-invitation.en.json" with { type: "json" };

const DOMAIN = "xn--bcher-kva.example";
const READABLE = "bücher.example";

afterEach(cleanup);

it("the letter reads the guest address with the decoded domain", () => {
  render(
    <TextProvider locale="en" messages={readerEn} timeZone="UTC">
      <InvitationGuests
        invitees={[
          { name: " ", address: `team@${DOMAIN}`, role: "required", answer: "none" },
          { name: "Jo", address: `room@${DOMAIN}`, role: "required", answer: "none" },
        ]}
      />
    </TextProvider>,
  );
  expect(document.body.textContent).toContain(`team@${READABLE}, Jo`);
  expect(document.body.textContent).not.toContain(DOMAIN);
});

it("the calendar row reads the guest address with the decoded domain", () => {
  const team: CalendarInvitee = {
    address: `team@${DOMAIN}`,
    name: " ",
    role: "required",
    answer: "none",
  };
  const room: CalendarInvitee = {
    address: `room@${DOMAIN}`,
    name: "Jo",
    role: "required",
    answer: "none",
    resource: true,
  };
  const guests = [team, room];
  const { container } = render(
    <TextProvider locale="en" timeZone="UTC" messages={calendarEn}>
      <EventInvitees guests={guests} organizer={null} confirmed={undefined} />
    </TextProvider>,
  );
  fireEvent.click(container.querySelector<HTMLButtonElement>("button.cal-guest-toggle")!);

  const bolds = [...document.querySelectorAll("b")].map((el) => el.textContent);
  expect(bolds.filter((shown) => shown === `team@${READABLE}`)).toHaveLength(1);
  expect(bolds).toContain("Jo");
  const smalls = [...document.querySelectorAll("small.cal-guest-meta")].map((el) => el.textContent);
  expect(smalls).toContain(`room@${READABLE}`);
  for (const el of document.querySelectorAll("b, small.cal-guest-meta")) {
    expect(el.textContent).not.toContain(DOMAIN);
  }
  expect(guests[0]).toEqual(team);
  expect(team.address).toBe(`team@${DOMAIN}`);
});
