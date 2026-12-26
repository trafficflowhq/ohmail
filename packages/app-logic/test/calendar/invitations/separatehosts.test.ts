/** Two unanswered requests that share mailbox, uid and day but come from different organizers stay two rows. */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { MessageInvitationDTO } from "@ohmail/wire";
import { letterInvitations } from "../../../src/calendar/invitations/index.js";
import { OWN, ZURICH } from "./fixtures.js";

const invited = (
  id: string,
  organizer: string,
  over: Partial<MessageInvitationDTO> = {},
  mailboxId = "box",
  folder = "INBOX",
) => ({
  id,
  mailboxId,
  subject: id,
  folder,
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

const listed = (letters: ReturnType<typeof invited>[]) =>
  letterInvitations({
    letters,
    events: [],
    ownAddresses: [OWN],
    todayKey: "2026-11-16",
    zone: ZURICH,
    zones: intlZones(),
  });

describe("two organizers reusing a meeting id", () => {
  it("keeps both requests when their organizers differ", () => {
    const rows = listed([invited("letter-a", "one@studio.test"), invited("letter-b", "two@studio.test")]);
    expect(rows.map((row) => row.letter)).toEqual(["letter-a", "letter-b"]);
    expect(rows.map((row) => row.answer)).toEqual(["none", "none"]);
  });

  it("keeps one row when the second request repeats the first organizer in another case", () => {
    const rows = listed([
      invited("letter-a", "one@studio.test"),
      invited("letter-b", "one@studio.test", { organizer: " ONE@studio.test " }),
    ]);
    expect(rows.map((row) => row.letter)).toEqual(["letter-a"]);
  });
});
