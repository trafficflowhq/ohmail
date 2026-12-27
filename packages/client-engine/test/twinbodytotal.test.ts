import type { EngineMessage, Folder, MailboxProfileEntity, RuleEntity as RuleDTO } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { MemoryMirrorStore, rulesInPlay, type SyncChange } from "@ohmail/client-engine";

/**
 * TWO READ MAILBOXES, ONE SENDER, ONE BODY TERM. The contact card's rule line counts the rows a rule
 * files, and a body term is counted only where this client holds the text of the rows it could claim.
 * Two copies of that rule (one per mailbox) collapse into one line, so the line's count is unknown
 * while EITHER mailbox's text is still missing — not merely while the first-read copy's is.
 */

const AT = "2026-09-26T08:00:00.000Z";
const SENDER = "reader@press.test";
const FIRST = "mb-first";
const SECOND = "mb-second";
let seq = 0;

function letter(id: string, mailboxId: string): EngineMessage {
  return {
    id, accountId: "acct", mailboxId, threadId: null, messageIdHeader: null, subject: `s ${id}`,
    from: { name: null, address: SENDER }, to: [], cc: [], date: AT, folder: "ohmail/News" as Folder,
    snippet: "", unread: true, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: AT,
  };
}

/** Each mailbox's own copy of the same rule, at the priorities the organizer published. */
function senderRule(mailboxId: string, priority: number): RuleDTO {
  return {
    id: `profile:${mailboxId}:0`, kind: "sender", match: SENDER, destination: "ohmail/News" as Folder,
    priority, provenance: "manual", enabled: true, subjectContains: null, bodyContains: "Blue",
    stats: { hits: 0, lastHitAt: null, demotions: 0 }, createdAt: AT, updatedAt: AT,
  } as RuleDTO;
}

function profile(mailboxId: string, rule: RuleDTO): MailboxProfileEntity {
  return { mailboxId, rules: [rule], asOf: AT, from: { kind: "local", name: "Host", since: null }, updatedAt: AT };
}

const onFirst = letter("letter-first", FIRST);
const onSecond = letter("letter-second", SECOND);
const firstRule = senderRule(FIRST, 2);
const secondRule = senderRule(SECOND, 1);

/** The mirror with both letters, both documents, and only the listed bodies held. */
async function mirror(ready: string[]): Promise<MemoryMirrorStore> {
  const store = new MemoryMirrorStore();
  await store.load();
  const rows: Array<{ type: string; id: string; entity: unknown }> = [
    { type: "message", id: onFirst.id, entity: onFirst },
    { type: "message", id: onSecond.id, entity: onSecond },
    { type: "mailbox_profile", id: FIRST, entity: profile(FIRST, firstRule) },
    { type: "mailbox_profile", id: SECOND, entity: profile(SECOND, secondRule) },
  ];
  await store.applyChanges(rows.map((r) => ({ ...r, op: "create", seq: ++seq, updatedAt: AT })) as SyncChange[]);
  await store.commitLocal(
    ready.map((id) => ({ type: "message_body", id, entity: { messageId: id, state: "ready", text: "Blue", html: null } })),
    [],
  );
  return store;
}

function play(store: MemoryMirrorStore) {
  return rulesInPlay({
    reader: store, placeOf: new Map(), subject: [onFirst, onSecond], scope: "sender", match: SENDER,
  });
}

describe("the same body rule in two mailboxes", () => {
  it("counts nothing while the second mailbox's text is the one missing", async () => {
    const inPlay = play(await mirror([onFirst.id]));
    expect(inPlay.lines).toHaveLength(1);
    expect(inPlay.lines[0]!.rules.map((r) => r.id)).toEqual([firstRule.id, secondRule.id]);
    expect(inPlay.lines[0]!.count, "the second copy is not counted yet").toBeNull();
  });

  it("counts nothing while the first mailbox's text is the one missing", async () => {
    const inPlay = play(await mirror([onSecond.id]));
    expect(inPlay.lines).toHaveLength(1);
    expect(inPlay.lines[0]!.rules).toHaveLength(2);
    expect(inPlay.lines[0]!.count).toBeNull();
  });

  it("counts both rows once both texts are held", async () => {
    const inPlay = play(await mirror([onFirst.id, onSecond.id]));
    expect(inPlay.lines).toHaveLength(1);
    expect(inPlay.lines[0]!.rules).toHaveLength(2);
    expect(inPlay.lines[0]!.count).toBe(2);
  });
});