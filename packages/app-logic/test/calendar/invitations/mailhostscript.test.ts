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

describe("the organizer of a mailed invitation reads the way a calendar row does", () => {
  const organizer = ["host", "xn--bcher-kva.test"].join("@");

  it("decodes the encoded domain when another sender forwarded the invitation", () => {
    const [row] = rows([letter("forwarded", { address: "courier@relay.test", name: "Courier" }, organizer)]);
    expect(row.organizer).toBe("host@bücher.test");
  });

  it("reads a blank sender name as the organizer's readable address", () => {
    const [row] = rows([letter("blank", { address: organizer, name: "   " }, organizer)]);
    expect(row.organizer).toBe("host@bücher.test");
  });

  it("keeps a real sender name exactly as written, spaces and all", () => {
    const [row] = rows([letter("named", { address: organizer, name: " Team " }, organizer)]);
    expect(row.organizer).toBe(" Team ");
  });
});
