/** @vitest-environment jsdom */
/** One organizer whose domain has two spellings: the card counts it once and still shows the visitor's answer. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CalendarInvitee } from "@ohmail/wire";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import { eventDetails } from "../../src/calendar/event-card-details.js";
import { TextProvider, useText, type Messages } from "../../src/text/index.js";

const WORDS = calendarEn as unknown as Messages;
const at = (local: string, host: string) => [local, host].join("@");
const hostSeat = at("host", "bücher.example");
const encodedSeat = at("host", "xn--bcher-kva.example");
const visitorSeat = at("visitor", "bücher.example");
const encodedVisitor = at("visitor", "xn--bcher-kva.example");

const hostRow: CalendarInvitee = { address: encodedSeat, name: "Host", role: "required", answer: "accepted" };
const visitorRow: CalendarInvitee = { address: visitorSeat, name: "Visitor", role: "required" };
// A look-alike local part on the same domain stays its own guest, never the organizer's seat.
const twinRow: CalendarInvitee = {
  address: at("hosts", "xn--bcher-kva.example"),
  name: "Twin host",
  role: "required",
};

const record = {
  id: "m",
  uid: "m",
  writes: [],
  alarms: [],
  invitees: [hostRow, visitorRow, twinRow],
  organizer: { name: "Host", address: hostSeat },
  ownOrganizer: false,
  repeat: null,
} as unknown as CalendarEventRecord;

const confirmed = {
  uid: "m",
  writes: [],
  invitees: [
    { address: encodedSeat, answer: "accepted" },
    { address: encodedVisitor, answer: "declined" },
  ],
} as unknown as CalendarEventRecord;

function CardRows({ own }: { own: readonly string[] | null }) {
  const t = useText("calendar");
  return (
    <dl>
      {eventDetails(record, confirmed, own, t, "en").map((row) => (
        <div key={row.label}>
          <dt>{row.label}</dt>
          <dd>{row.children ?? row.text}</dd>
        </div>
      ))}
    </dl>
  );
}

function renderRows(own: readonly string[] | null) {
  return render(
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <CardRows own={own} />
    </TextProvider>,
  );
}

afterEach(cleanup);

describe("one organizer across the two domain spellings", () => {
  it("shows no From row and the visitor's no, and keeps the look-alike seat apart", () => {
    renderRows([encodedSeat]);
    expect(screen.queryByText("From"), "the organizer is one of the account's own seats").toBeNull();
    const toggle = document.querySelector("button.cal-guest-toggle")!;
    const summary = document.getElementById(toggle.getAttribute("aria-describedby")!);
    expect(summary?.textContent, "the look-alike seat has not answered").toBe("1 no · 1 Pending");
    fireEvent.click(toggle);
    const region = screen.getByRole("region", { name: "Invitees" });
    expect(region.textContent).toContain("Host");
    expect(region.textContent).toContain("Twin host");
    const visitorRowText = Array.from(region.querySelectorAll("li")).find((li) =>
      li.textContent?.includes("Visitor"),
    )?.textContent;
    expect(visitorRowText).toContain("no");
  });

  it("still says From when the account knows none of the seats", () => {
    renderRows([]);
    expect(screen.getByText("From")).toBeDefined();
  });
});
