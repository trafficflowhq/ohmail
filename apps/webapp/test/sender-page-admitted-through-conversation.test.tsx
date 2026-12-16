/** @vitest-environment jsdom */
import type { EngineMessage, Folder, RuleEntity as RuleDTO } from "@ohmail/wire";
import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryMirrorStore, OhmailEngine, type SyncChange } from "@ohmail/client-engine";
import { ISO, act, installShellEnv, mailbox, mountShell, teardownShellEnv, tick } from "./fixtures/live-walk-shell";
import en from "../messages/en.json";

/**
 * THE SENDER PAGE SAYS HOW A SENDER CAME IN (owner, 7 Dec 2026): "the replier becomes an accepted
 * sender … marked as admitted through that conversation (the sender page says so)". A sender whose
 * rule the gate wrote because they replied in a conversation the person accepted carries that line on
 * their card; once the person changed that sender by hand, the card says what the person chose and
 * no longer that line. The shipped shell over a real engine.
 */
const ME = "walker@example.invalid";
const DIANA = "diana@achermann.example";
const INBOX = "INBOX" as Folder;
let seq = 0;

const letter: EngineMessage = {
  id: "d1", accountId: "acct_local_1", mailboxId: "mb_1", threadId: "thread-cosmiq", messageIdHeader: null,
  subject: "Re: Cosmiq Universe", from: { name: "Diana", address: DIANA }, to: [{ name: null, address: ME }], cc: [],
  date: ISO, folder: INBOX, snippet: "Count me in.", unread: true, hasAttachments: false, attachmentCount: 0,
  sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
  triage: null, labels: [], remoteContent: "none", updatedAt: ISO,
} as unknown as EngineMessage;

const rule = (extra: Partial<RuleDTO> = {}) => ({
  id: "rule_diana", kind: "sender", match: DIANA, destination: "INBOX", priority: 0, provenance: "promoted",
  enabled: true, stats: { hits: 0, lastHitAt: null, demotions: 0 }, createdAt: ISO, updatedAt: ISO,
  admittedThreadId: "thread-cosmiq", ...extra,
}) as unknown as RuleDTO;

async function cardOf(r: RuleDTO): Promise<ReturnType<typeof within>> {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges([
    { type: "message", op: "create", id: letter.id, seq: ++seq, updatedAt: ISO, entity: letter },
    { type: "rule", op: "create", id: r.id, seq: ++seq, updatedAt: ISO, entity: r },
  ] as unknown as SyncChange[]);
  const engine = new OhmailEngine({
    store,
    adapter: {
      sync: async () => ({
        changes: { creates: [], updates: [], moves: [], deletes: [] },
        cursor: store.getCursor(), hasMore: false, serverTime: ISO,
      }),
      mutate: async () => ({ changes: [], seq: null }),
      fetchBody: async () => null,
    },
  } as never);
  const host = await mountShell([mailbox({ id: "mb_1", address: ME, organizerRole: "organizer", lastSyncAt: ISO } as never)],
    { engine });
  await tick(50);
  await act(async () => { within(host).getByRole("button", { name: (name, node) => node.matches(".oh-row-open") && /Diana/.test(name) }).click(); });
  await tick(50);
  const reading = within(screen.getByRole("region", { name: "Open message" }));
  const sender = reading.getAllByRole("button").find((button) => button.getAttribute("aria-haspopup") === "dialog");
  expect(sender, "the sender control is drawn").toBeTruthy();
  await act(async () => { sender!.click(); });
  await tick(50);
  return within(screen.getByRole("dialog", { name: /^Options for / }));
}

beforeEach(() => { installShellEnv(); process.env.NEXT_PUBLIC_API_BASE = ""; });
afterEach(async () => { await teardownShellEnv(); process.env.NEXT_PUBLIC_API_BASE = "/api"; });

describe("the card of a sender let in through a conversation", () => {
  it("says they came in through a conversation the person accepted", async () => {
    const card = await cardOf(rule());
    expect(card.getByText(en.screening.admittedThroughConversation)).toBeTruthy();
  });

  it("CONTROL: a sender the person changed by hand carries no such line", async () => {
    const card = await cardOf(rule({ personDecided: true }));
    expect(card.queryByText(en.screening.admittedThroughConversation)).toBeNull();
  });

  it("CONTROL: a sender the person screened in themselves carries no such line", async () => {
    const card = await cardOf(rule({ admittedThreadId: undefined, personDecided: true }));
    expect(card.queryByText(en.screening.admittedThroughConversation)).toBeNull();
  });
});
