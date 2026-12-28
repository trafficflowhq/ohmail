import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import { letterInvitations } from "../../../src/calendar/invitations/index.js";
import { OWN, ZURICH } from "./fixtures.js";

const letter = (id: string, from: { address: string; name: string }, organizer: string) => ({
  id,
  mailboxId: "box",
  subject: id,
  folder: "INBOX",
  from,
  invitation: {
    method: "REQUEST" as const,
    uid: "gather",
    recurrenceId: "",
    sequence: 0,
    start: "20261118T110000Z",
    startsAt: "2026-11-18T11:00:00.000Z",
    organizer,
    invitedAddress: OWN,
    answer: null,
    answeredAt: null,
  },
});

const rows = (letters: ReturnType<typeof letter>[]) =>
  letterInvitations({
    letters,
    events: [],
    ownAddresses: [OWN],
    todayKey: "2026-11-16",
    zone: ZURICH,
    zones: intlZones(),
  });

describe("the sender's name stays when the domains differ only in their spelling", () => {
  const plain = ["library", "bücher.test"].join("@");
  const encoded = ["library", "xn--bcher-kva.test"].join("@");

  it("keeps the name across a plain and an encoded domain", () => {
    const [row] = rows([letter("mixed", { address: plain, name: "Library" }, encoded)]);
    expect(row.organizer).toBe("Library");
  });

  it("keeps the name across the other spelling too", () => {
    const [row] = rows([letter("swapped", { address: encoded, name: "Library" }, plain)]);
    expect(row.organizer).toBe("Library");
  });

  it("falls back to the readable address when the local part differs", () => {
    const organizer = ["host", "xn--bcher-kva.test"].join("@");
    const [row] = rows([letter("stranger", { address: "someone@relay.test", name: "Stranger" }, organizer)]);
    expect(row.organizer).toBe("host@bücher.test");
  });
});
