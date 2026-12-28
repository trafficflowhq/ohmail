import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { MessageInvitationDTO } from "@ohmail/wire";
import { letterInvitations } from "../../../src/calendar/invitations/index.js";
import { event, OWN, ZURICH } from "./fixtures.js";

const HOST = ["host", "example.invalid"].join("@");

const invited = (id: string, over: Partial<MessageInvitationDTO> = {}, folder = "INBOX") => ({
  id,
  mailboxId: "box",
  subject: id,
  folder,
  from: { address: HOST, name: "Host" },
  invitation: {
    method: "REQUEST" as const,
    uid: "lunch",
    recurrenceId: "",
    sequence: 0,
    start: "20261118T110000Z",
    startsAt: "2026-11-18T11:00:00.000Z",
    organizer: HOST,
    invitedAddress: OWN,
    answer: null,
    answeredAt: null,
    ...over,
  },
});

const shown = (letters: ReturnType<typeof invited>[], events: { record: ReturnType<typeof event> }[]) =>
  letterInvitations({
    letters,
    events,
    ownAddresses: [OWN],
    todayKey: "2026-11-16",
    zone: ZURICH,
    zones: intlZones(),
  });

describe("the held index only knows meetings a letter names", () => {
  it("indexes no held record whose meeting no letter names", () => {
    let reads = 0;
    const letter = invited("lunch-letter");
    const kept = event("supper", "20261119", {
      uid: "supper",
      myAnswer: "none",
      organizer: { address: HOST, name: "Host" },
    });
    const events = [
      {
        record: {
          ...kept,
          get recurrenceId() {
            reads++;
            return kept.recurrenceId;
          },
        },
      },
    ];
    const rows = shown([letter], events);
    expect(rows.map((row) => row.letter)).toEqual(["lunch-letter"]);
    expect(reads).toBe(0);
  });

  it("still holds the day a letter names, through the key index", () => {
    let reads = 0;
    const letter = invited("lunch-letter");
    const kept = event("lunch", "20261118", {
      uid: "lunch",
      myAnswer: "none",
      recurrenceId: "",
      organizer: { address: HOST, name: "Host" },
    });
    const events = [
      {
        record: {
          ...kept,
          get recurrenceId() {
            reads++;
            return "";
          },
        },
      },
    ];
    expect(shown([letter], events)).toEqual([]);
    expect(reads).toBe(1);
  });
});
