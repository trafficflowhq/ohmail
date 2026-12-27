/** A held copy of one organizer's invitation must not hide the other organizer's request with the same meeting id. */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { MessageInvitationDTO } from "@ohmail/wire";
import { letterInvitations } from "../../../src/calendar/invitations/index.js";
import { invitation, OWN, ZURICH } from "./fixtures.js";

const invited = (id: string, organizer: string, over: Partial<MessageInvitationDTO> = {}) => ({
  id,
  mailboxId: "box",
  subject: id,
  folder: "INBOX",
  from: { address: organizer, name: organizer },
  invitation: {
    method: "REQUEST" as const,
    uid: "lunch",
    recurrenceId: "",
    sequence: 0,
    start: "20261118",
    startsAt: null,
    organizer,
    invitedAddress: OWN,
    answer: null,
    answeredAt: null,
    ...over,
  },
});

const shown = (letters: ReturnType<typeof invited>[], events: { record: ReturnType<typeof invitation> }[]) =>
  letterInvitations({
    letters,
    events,
    ownAddresses: [OWN],
    todayKey: "2026-11-16",
    zone: ZURICH,
    zones: intlZones(),
  });

const dayStart = { kind: "date" as const, value: "20261118" };
const dayEnd = { kind: "date" as const, value: "20261119" };
const keptBy = (organizer: string | null) =>
  invitation("kept", "20261118", {
    uid: "lunch",
    organizer: organizer === null ? null : { address: organizer, name: organizer },
    start: dayStart,
    end: dayEnd,
  });

describe("two organizers with a copy on the calendar", () => {
  it("keeps the other organizer's request when the copy is the first one's", () => {
    const rows = shown(
      [invited("letter-a", "one@studio.test"), invited("letter-b", "two@studio.test")],
      [{ record: keptBy("one@studio.test") }],
    );
    expect(rows.map((row) => row.letter)).toEqual(["letter-b"]);
  });

  it("still keeps the other organizer's request when the first one's organizer differs in case and padding", () => {
    const rows = shown(
      [
        invited("letter-a", "one@studio.test", { organizer: " ONE@studio.test " }),
        invited("letter-b", "two@studio.test"),
      ],
      [{ record: keptBy("one@studio.test") }],
    );
    expect(rows.map((row) => row.letter)).toEqual(["letter-b"]);
  });

  it("still hides the request when the held copy names no organizer", () => {
    const rows = shown([invited("letter-a", "one@studio.test")], [{ record: keptBy(null) }]);
    expect(rows).toEqual([]);
  });
});
