/** @vitest-environment jsdom */
/** A name of invisible marks must not print an empty or doubled word: the address stands in. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CalendarInvitee } from "@ohmail/wire";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import { faceOf, type FaceWords } from "../../src/calendar/faces.js";
import { EventInvitees } from "../../src/calendar/EventInvitees.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const words: FaceWords = {
  busy: () => "Busy",
  waitingDevice: "Waiting",
  waitingProvider: "Saving",
  notSaved: "Not saved",
  replyUnconfirmed: "Checking",
};
const WORDS = calendarEn as unknown as Messages;
// The finding's guest mark, spelled by number so no invisible glyph can be swapped in.
const MARK = String.fromCharCode(0x34f);
const start = { kind: "date" as const, year: 2026, month: 12, day: 25 };
const end = { kind: "date" as const, year: 2026, month: 12, day: 26 };

function makeEvent(
  organizer: { address: string; name?: string },
  invitees: { address: string; name?: string }[],
) {
  const record = {
    id: "e",
    calendarId: "c",
    uid: "e",
    status: "confirmed" as const,
    title: "Lunch",
    start,
    end,
    organizer,
    myAnswer: null,
    invitees,
    writes: [],
  };
  return {
    occurrence: { uid: "e", key: "", source: "single", start, end, event: record },
    key: null,
    day: "2026-12-25",
    record,
    series: null,
    writes: { waiting: null, refusal: null, refusedWriteId: null },
    calendar: { id: "c", access: "reader", connectionId: "conn-1", subscribed: false },
  } as unknown as Parameters<typeof faceOf>[0];
}

function openRegion(guests: readonly CalendarInvitee[]) {
  const { container } = render(
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <EventInvitees guests={guests} organizer={null} confirmed={undefined} />
    </TextProvider>,
  );
  fireEvent.click(container.querySelector<HTMLButtonElement>("button.cal-guest-toggle")!);
  return screen.getByRole("region", { name: /invitees/i });
}

afterEach(cleanup);

describe("guest rows and agenda names with a name that draws nothing", () => {
  it("names an invisible guest by the address, once, in people and in the row", () => {
    const face = faceOf(
      makeEvent({ address: "host", name: "​" }, [{ address: "guest", name: MARK }]),
      new Map(),
      words,
      "neutral",
      null,
      false,
    );
    expect(face.people).toEqual(["host", "guest"]);
    cleanup();
    const region = openRegion([{ address: "guest", name: MARK, role: "required", answer: "none" }]);
    expect(region.querySelector(".cal-guest-person")!.textContent).toBe("guest");
  });

  it("keeps a real name in bold with the plain address under it, searchable by the raw address", () => {
    const face = faceOf(
      makeEvent({ address: "host", name: "​" }, [{ address: "guest", name: "Mia" }]),
      new Map(),
      words,
      "neutral",
      null,
      false,
    );
    expect(face.people).toContain("Mia");
    expect(face.searchAddresses).toContain("guest");
    cleanup();
    const region = openRegion([{ address: "guest", name: "Mia", role: "required", answer: "none" }]);
    const row = region.querySelector(".cal-guest-person")!;
    expect(row.querySelector("b")!.textContent).toBe("Mia");
    expect(row.querySelector("small")!.textContent).toBe("guest");
  });
});
