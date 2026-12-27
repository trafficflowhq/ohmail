/** A row says the address it went to once, however the mailer spelled it. */
import { displayAddress } from "@ohmail/app-logic/text/idn";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, test } from "vitest";
import { rowPeople } from "../../src/ohbox/row-words.js";

/** The stored spelling of an internationalized domain, and the same one readably. */
const STORED = "pat@xn--bcher-kva.example";
const READABLE = "pat@bücher.example";

/** An own letter with only the fields the row functions read. */
function own(): EngineMessage {
  return {
    id: "s",
    accountId: "acct",
    mailboxId: "mb",
    threadId: "t",
    subject: "s",
    from: { name: "Me", address: "me@example.test" },
    to: [{ name: "", address: STORED }],
    date: "2026-10-04T12:02:00Z",
    folder: "SENT",
    unread: false,
  } as unknown as EngineMessage;
}

/** A sent row about one recipient, with the shell's words and the label it is given. */
function rowOf(recipient: { name?: string; address: string }, label: string): Parameters<typeof rowPeople> {
  return [
    [],
    [{ letter: own(), you: true }],
    { face: { to: [recipient] } },
    { name: (m: EngineMessage) => m.from.name, address: () => undefined, mailbox: displayAddress },
    { label },
    "Me",
    "en",
  ] as unknown as Parameters<typeof rowPeople>;
}

describe("the address a row went to", () => {
  test("a name that is only the address leaves the address to be said once", () => {
    for (const recipient of [{ name: STORED, address: STORED }, { address: STORED }]) {
      const result = rowPeople(...rowOf(recipient, `To ${READABLE}`));
      expect(result.sentAddress).toBeUndefined();
      expect(result.people).toEqual([{ name: READABLE, address: STORED }]);
    }
  });

  test("a real name keeps the address beside it", () => {
    const result = rowPeople(...rowOf({ name: "Pat", address: STORED }, "To Pat"));
    expect(result.people).toEqual([{ name: "Pat", address: STORED }]);
    expect(result.sentAddress).toBe(READABLE);
  });
});
