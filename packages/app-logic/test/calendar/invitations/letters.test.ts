import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { MessageInvitationDTO } from "@ohmail/wire";
import { invitationStandingOf, letterInvitations } from "../../../src/calendar/invitations/index.js";
import { event, OWN, ZURICH } from "./fixtures.js";

const invited = (id: string, over: Partial<MessageInvitationDTO> = {}, folder = "INBOX") => ({
  id,
  mailboxId: "box",
  subject: id,
  folder,
  from: { address: "mila@studio.test", name: "Mila" },
  invitation: {
    method: "REQUEST" as const,
    uid: "lunch",
    recurrenceId: "",
    sequence: 0,
    start: "20261118T110000Z",
    startsAt: "2026-11-18T11:00:00.000Z",
    organizer: "mila@studio.test",
    invitedAddress: OWN,
    answer: null,
    answeredAt: null,
    ...over,
  },
});

describe("an invitation in a letter", () => {
  it("is replaced by a later revision and ended by a later cancellation, of the same organizer alone", () => {
    const first = invited("first");
    const second = invited("second", { sequence: 1 });
    expect(invitationStandingOf(first, [first, second])).toEqual({
      cancelled: false,
      cancelledBy: null,
      replacedBy: "second",
    });
    expect(invitationStandingOf(second, [first, second])).toEqual({
      cancelled: false,
      cancelledBy: null,
      replacedBy: null,
    });
    const off = invited("off", { method: "CANCEL", sequence: 2 });
    expect(invitationStandingOf(second, [first, second, off])).toMatchObject({
      cancelled: true,
      cancelledBy: "off",
    });
    // The whole series was cancelled: that letter does not take one of its days off the calendar.
    const day = invited("day", { recurrenceId: "1795000000000" });
    expect(invitationStandingOf(day, [day, off])).toMatchObject({ cancelled: true, cancelledBy: null });
    const other = invited("other", { method: "CANCEL", sequence: 2, organizer: "eve@elsewhere.test" });
    expect(invitationStandingOf(second, [second, other]).cancelled).toBe(false);
  });

  it("waits in the list until the calendar holds it, and only while it stands and is still to come", () => {
    const listed = (letters: ReturnType<typeof invited>[], events: ReturnType<typeof event>[] = []) =>
      letterInvitations({
        letters,
        events: events.map((record) => ({ record })),
        ownAddresses: [OWN],
        todayKey: "2026-11-16",
        zone: ZURICH,
        zones: intlZones(),
      }).map((row) => [row.letter, row.day, row.answer]);
    const lunch = invited("lunch");
    expect(listed([lunch, invited("said", { uid: "said", answer: "accepted", start: "20261117" })])).toEqual([
      ["said", "2026-11-17", "accepted"],
      ["lunch", "2026-11-18", "none"],
    ]);
    expect(listed([lunch, invited("changed", { sequence: 1 })])).toEqual([["changed", "2026-11-18", "none"]]);
    expect(listed([lunch], [event("copy", "20261118", { uid: "lunch", myAnswer: "none" })])).toEqual([]);
    // The letter names the day in its file's own zone; the calendar has read that file and keeps the moment.
    const day = invited("day", { uid: "weekly", recurrenceId: "Customized Time Zone|20261118T0900|false" });
    const kept = event("kept", "20261118", {
      uid: "weekly",
      myAnswer: "accepted",
      recurrenceId: String(Date.UTC(2026, 10, 18, 8)),
      start: { kind: "zoned", value: "20261118T110000", zone: ZURICH },
    });
    expect(listed([day], [kept])).toEqual([]);
    expect(listed([day], [{ ...kept, recurrenceId: String(Date.UTC(2026, 10, 25, 8)) }])).toHaveLength(1);
    expect(listed([invited("past", { startsAt: "2026-11-02T11:00:00.000Z" })])).toEqual([]);
    expect(listed([invited("mine", { organizer: OWN }), invited("junk", {}, "ohmail/Quarantine")])).toEqual(
      [],
    );
  });
});
