/**
 * THE ACCOUNT'S OWN COPY OF A SEND WEARS THE ACCOUNT'S OWN FROM. The confirm-time copy (`sentOverlayMessage`) is the
 * person's own letter on screen until the Sent copy the server filed takes its place. A Cloud tab's mirror carries no
 * `mailbox` rows, and a forward answers no letter (`inReplyTo: null`): its copy came with an empty From, a "?" for a
 * face and no name. It takes the From the mailbox's own Sent mail in the mirror wears, else the address the forwarded
 * letter was sent to, as a reply's copy takes the address its answered letter was sent to.
 */
import { describe, expect, it } from "vitest";
import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import { sentOverlayMessage, type EntityReader } from "../src/index.js";

const ME = { name: "Mila Arnold", address: "mila@lichtgrat.example" };
const GIULIA = { name: "Giulia Ferrari", address: "giulia@terraglaze.example" };
const BEN = { name: "Ben Arnold", address: "ben@lichtgrat.example" };

const letter = (id: string, o: Partial<EngineMessage> = {}): EngineMessage =>
  ({
    id,
    accountId: "a1",
    mailboxId: "mb1",
    threadId: "t1",
    messageIdHeader: `<${id}@mail.example>`,
    folder: "INBOX",
    subject: "Glaze delivery",
    from: GIULIA,
    to: [ME],
    cc: [],
    date: "2026-12-01T09:00:00.000Z",
    unread: false,
    labels: [],
    snippet: "",
    hasAttachments: false,
    attachmentCount: 0,
    updatedAt: "2026-12-01T09:00:00.000Z",
    ...o,
  }) as unknown as EngineMessage;

/** A mirror of messages alone: no `mailbox` rows, as a Cloud tab's. */
function mirror(messages: EngineMessage[]): EntityReader {
  const of = (type: string) => (type === "message" ? messages : []);
  return {
    get: <T,>(type: string, id: string) => of(type).find((m) => m.id === id) as T | undefined,
    list: <T,>(type: string) => of(type) as T[],
    entries: <T,>(type: string) => of(type).map((m) => ({ id: m.id, entity: m as T, seq: 1 })),
    version: () => 1,
  } as unknown as EntityReader;
}

const forward = (forwardOf: string): Extract<EngineMutation, { kind: "mail_send" }> => ({
  kind: "mail_send",
  inReplyTo: null,
  forwardOf,
  mailboxId: "mb1",
  threadId: "t1",
  subject: "Fwd: Glaze delivery",
  to: [BEN],
  body: "For Thursday.",
});

const ctx = { now: () => new Date("2026-12-02T09:00:00.000Z"), uuid: () => "copy-1" };

describe("the confirm-time copy of a forward, in a mirror with no mailbox rows", () => {
  it("wears the From of the mailbox's own Sent mail", () => {
    const reader = mirror([
      letter("g1"),
      letter("old-sent", { folder: "Sent" as EngineMessage["folder"], from: { name: "M. Arnold", address: ME.address }, to: [GIULIA], date: "2026-11-01T09:00:00.000Z" }),
      letter("sent", { folder: "Sent" as EngineMessage["folder"], from: ME, to: [GIULIA], date: "2026-11-20T09:00:00.000Z" }),
      letter("other-mailbox", { mailboxId: "mb2", folder: "Sent" as EngineMessage["folder"], from: BEN, to: [GIULIA], date: "2026-11-30T09:00:00.000Z" }),
    ]);
    const copy = sentOverlayMessage(reader, forward("g1"), "<sent-1@mail.example>", ctx);
    expect(copy?.from).toEqual(ME);
  });

  it("wears the address the forwarded letter was sent to where the mirror holds no own Sent mail", () => {
    const copy = sentOverlayMessage(mirror([letter("g1")]), forward("g1"), "<sent-1@mail.example>", ctx);
    expect(copy?.from).toEqual(ME);
  });
});
