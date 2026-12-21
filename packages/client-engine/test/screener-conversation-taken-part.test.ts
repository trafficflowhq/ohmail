import type { EngineMessage, MutationOutcome, ScreenerWaitingWire } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import {
  consentPartition,
  MemoryMirrorStore,
  ohboxView,
  OhmailEngine,
  presentationReader,
  screenerSegments,
  type EngineAdapter,
  type EntityReader,
  type SyncChange,
  type SyncResponse,
} from "../src/index.js";

/**
 * A CONVERSATION THE PERSON TOOK PART IN NEVER WAITS (owner, 21 Dec 2026: "why does it screen [this
 * person] in again, he's already in my ohbox and I have a running thread"). Four letters from one
 * person sit in the Ohbox, the person answered three times, and the store still held their newest reply
 * from before the fix. The store's page lists them, and the partition used to present the held reply and
 * all four Ohbox letters at the gate. A letter the person wrote on the conversation names them, so none
 * of it waits; a held letter needs its provider's pass for that, as the gate's own conversation route
 * does. Every name and address is invented.
 */

const NOW = new Date(Date.UTC(2026, 11, 21, 9));
const OWN = "pia.moser@own.test";
const MARA = "mara.lindqvist@orchard.test";
const JONAS = "jonas.brandt@elsewhere.test";
const NOVA = "nova@stranger.test";
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function msg(id: string, over: Partial<EngineMessage>): EngineMessage {
  const date = over.date ?? ago(2);
  return {
    id, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
    subject: "Re: the orchard lease", from: { name: null, address: "x@example.test" },
    to: [], cc: [], date, folder: "INBOX", snippet: "s", unread: false,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: date, ...over,
  };
}

const theirs = (id: string, h: number) => msg(id, {
  threadId: "t-lease", from: { name: "Mara Lindqvist", address: MARA }, to: [{ name: null, address: OWN }],
  date: ago(h), authVerdict: "pass",
});
const mine = (id: string, h: number) => msg(id, {
  threadId: "t-lease", folder: "Sent" as EngineMessage["folder"], from: { name: null, address: OWN },
  to: [{ name: null, address: MARA }], date: ago(h),
});

/** The report's conversation, and the store's held reply in it. */
function conversation(heldAuth: EngineMessage["authVerdict"]): EngineMessage[] {
  return [
    theirs("m1", 30 * 24), mine("s1", 29 * 24), theirs("m2", 22 * 24), mine("s2", 21 * 24),
    theirs("m3", 15 * 24), mine("s3", 14 * 24), theirs("m4", 7 * 24),
    { ...theirs("m5", 3), folder: "ohmail/Screener", unread: true, authVerdict: heldAuth },
    // Somebody new replying into the same conversation, whom the person never wrote to.
    msg("j1", { threadId: "t-lease", folder: "ohmail/Screener", from: { name: null, address: JONAS }, to: [{ name: null, address: OWN }], authVerdict: "pass", unread: true }),
    // A stranger in a conversation of their own.
    msg("n1", { threadId: "t-other", folder: "ohmail/Screener", from: { name: null, address: NOVA }, to: [{ name: null, address: OWN }], authVerdict: "pass", unread: true }),
  ];
}

/** The store's page before its retro ran: all three held senders. */
function page(messages: readonly EngineMessage[]): ScreenerWaitingWire {
  const held = messages.filter((m) => m.folder === "ohmail/Screener");
  return {
    items: held.map((m) => ({
      messageId: m.id, address: m.from.address, name: m.from.name, receivedAt: m.date!, subject: m.subject, snippet: "s", mailboxId: "mb",
    })),
    nextCursor: null, total: held.length, inFlight: [],
  };
}

async function world(messages: readonly EngineMessage[]): Promise<OhmailEngine> {
  let sent = false;
  const adapter = {
    sync: async (): Promise<SyncResponse> => {
      const creates: SyncChange[] = sent ? [] : [
        { type: "mailbox", op: "create", id: "mb", seq: 1, updatedAt: NOW.toISOString(), entity: { id: "mb", address: OWN } },
        ...messages.map((m, i): SyncChange => ({ type: "message", op: "create", id: m.id, seq: i + 2, updatedAt: m.updatedAt, entity: m })),
      ];
      sent = true;
      return { changes: { creates, updates: [], moves: [], deletes: [] }, cursor: "c", hasMore: false, serverTime: NOW.toISOString() };
    },
    mutate: async (): Promise<MutationOutcome> => ({ changes: [], seq: null }),
    fetchBody: async () => null,
    screenerWaiting: async () => page(messages),
  } as unknown as EngineAdapter;
  const engine = new OhmailEngine({ adapter, store: new MemoryMirrorStore(), now: () => NOW, storePolicy: { mode: "full" } });
  await engine.start();
  await engine.syncOnce();
  await engine.refreshScreenerWaiting();
  return engine;
}

const presented = (raw: EntityReader): EntityReader =>
  presentationReader(raw, consentPartition(raw, { now: NOW, ownAddresses: [OWN] }));
const folderOf = (pres: EntityReader, id: string) => pres.get<EngineMessage>("message", id)?.folder;

describe("the waiting set follows a conversation the person took part in", () => {
  it("the report: the four Ohbox letters stay in the Ohbox while the held reply waits for the server", async () => {
    const pres = presented((await world(conversation("pass"))).read());
    for (const id of ["m1", "m2", "m3", "m4"]) expect(folderOf(pres, id), id).toBe("INBOX");
    const box = ohboxView(pres);
    expect([...box.resurfaced, ...box.newForYou, ...box.previouslySeen].map((m) => m.id)).toEqual(
      expect.arrayContaining(["m1", "m2", "m3", "m4"]),
    );
    // Held, it is the server's to release (its retro reads the list headers and stored advice this copy cannot).
    expect(folderOf(pres, "m5")).toBe("ohmail/Screener");
    const row = screenerSegments(pres, NOW).waiting.find((w) => w.from.address === MARA);
    expect(row?.held.map((h) => h.id), "only the held letter, never the conversation's Ohbox letters").toEqual(["m5"]);
  });

  it("once the server let the reply in, nothing of the conversation waits; the others still do", async () => {
    const released = conversation("pass").map((m) => m.id === "m5" ? { ...m, folder: "INBOX" as const } : m);
    const pres = presented((await world(released)).read());
    expect(screenerSegments(pres, NOW).waiting.map((w) => w.from.address).sort()).toEqual([JONAS, NOVA]);
    for (const id of ["m1", "m2", "m3", "m4", "m5"]) expect(folderOf(pres, id), id).toBe("INBOX");
  });

  it("CONTROL: a forged letter from the person's own address outside Sent makes nobody a conversation partner", async () => {
    const forged = [
      msg("f1", { threadId: "t-forged", from: { name: null, address: OWN }, to: [{ name: null, address: OWN }], cc: [{ name: null, address: NOVA }], authVerdict: "pass" }),
      msg("n2", { threadId: "t-forged", from: { name: null, address: NOVA }, to: [{ name: null, address: OWN }], authVerdict: "pass", unread: true }),
      { ...msg("n3", { threadId: "t-forged", from: { name: null, address: NOVA }, to: [{ name: null, address: OWN }], authVerdict: "pass" }), folder: "ohmail/Screener" as const },
    ];
    const pres = presented((await world(forged)).read());
    expect(folderOf(pres, "n2"), "pulled to the gate as any unruled sender's").toBe("ohmail/Screener");
  });
});
