/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import { contactScreening } from "@ohmail/app-logic/press";
import { letterEventSeed } from "../../src/calendar/use-new-event.js";

/**
 * AN OLDER LETTER MAY OMIT A HEADER LIST ENTIRELY — no To line, or no Cc line. The reader's calendar seed and
 * the contact sheet must both read the surviving lists and nothing else, or opening such a letter throws.
 */
const SENDER = { name: "Trip Desk", address: "desk@trip.example" };
const CASEY = { name: "Casey", address: "casey@home.example" };

function olderLetter(to: EmailAddress[] | undefined, cc: EmailAddress[] | undefined): EngineMessage {
  return {
    id: "m",
    accountId: "a",
    mailboxId: "b",
    folder: "INBOX",
    subject: "Trip",
    snippet: "",
    from: SENDER,
    to,
    cc,
  } as unknown as EngineMessage;
}

type Recipient = { name: string | null; address: string };

function mockInput(letter: EngineMessage, address: string, ownAddresses: readonly string[]) {
  const reader = {
    get: (type: string, id: string) => (type === "message" && id === "m" ? letter : null),
    list: () => [],
  };
  const input = {
    engine: { verbRead: () => reader },
    press: { routing: { planOver: { current: null } } },
    seedId: "m",
    address,
    ownAddresses,
    consent: null,
    demo: true,
  };
  return input as unknown as Parameters<typeof contactScreening>[0];
}

describe("a letter that carries only one recipient list still opens", () => {
  it("seeds the calendar and names the contact from a letter with Cc only", () => {
    const letter = olderLetter(undefined, [CASEY]);
    const guests: Recipient[] = letterEventSeed(letter, []).guests;
    expect(guests).toEqual([
      { address: SENDER.address, name: SENDER.name },
      { address: CASEY.address, name: CASEY.name },
    ]);
    expect(contactScreening(mockInput(letter, CASEY.address, []))?.sender.name).toBe(CASEY.name);
  });

  it("does the same when Casey sits in To and there is no Cc", () => {
    const letter = olderLetter([CASEY], undefined);
    const guests: Recipient[] = letterEventSeed(letter, []).guests;
    expect(guests).toEqual([
      { address: SENDER.address, name: SENDER.name },
      { address: CASEY.address, name: CASEY.name },
    ]);
    expect(contactScreening(mockInput(letter, CASEY.address, []))?.sender.name).toBe(CASEY.name);
  });

  it("lists a person once when both lists name them and the sender is one's own", () => {
    const letter = olderLetter([CASEY], [CASEY]);
    const guests: Recipient[] = letterEventSeed(letter, [SENDER.address]).guests;
    expect(guests).toEqual([{ address: CASEY.address, name: CASEY.name }]);
  });
});
