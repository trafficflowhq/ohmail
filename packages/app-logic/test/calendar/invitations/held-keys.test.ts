import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { MessageInvitationDTO } from "@ohmail/wire";
import { letterInvitations } from "../../../src/calendar/invitations/index.js";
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

const shown = (letters: ReturnType<typeof invited>[], events: { record: ReturnType<typeof event> }[]) =>
  letterInvitations({
    letters,
    events,
    ownAddresses: [OWN],
    todayKey: "2026-11-16",
    zone: ZURICH,
    zones: intlZones(),
  });

describe("a held series with many changed days", () => {
  it("meets each held day at its stored key and reads no more", () => {
    let reads = 0;
    const letters = [];
    const events = [];
    for (let i = 0; i < 8; i++) {
      const key = String(Date.UTC(2026, 10, 18 + i, 8));
      letters.push(invited(`day-${i}`, { recurrenceId: key }));
      const record = event(`kept-${i}`, `202611${18 + i}`, {
        uid: "lunch",
        myAnswer: "none",
        recurrenceId: key,
      });
      events.push({
        record: {
          ...record,
          get recurrenceId() {
            reads++;
            return key;
          },
        },
      });
    }
    expect(shown(letters, events)).toEqual([]);
    expect(reads).toBeLessThanOrEqual(16);
  });

  it("still meets a wall-keyed day through the custom zone fallback", () => {
    const day = invited("day", { recurrenceId: "Custom/Town|20261118T0900|false" });
    const kept = event("kept", "20261118", {
      uid: "lunch",
      myAnswer: "none",
      recurrenceId: String(Date.UTC(2026, 10, 18, 8)),
      start: { kind: "zoned", value: "20261118T110000", zone: ZURICH },
    });
    expect(shown([day], [{ record: kept }])).toEqual([]);
  });
});
