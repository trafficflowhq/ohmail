import type { EngineMessage, MailboxProfileEntity, RuleEntity as RuleDTO } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { MemoryMirrorStore, rulesInPlay, type SyncChange } from "@ohmail/client-engine";

/**
 * THE DOMAIN CARD COUNTS EACH MAILBOX'S ROWS UNDER ITS OWN ORGANIZER. A read mailbox's sender rule
 * files its letters by that document, so the card must not claim them for the local domain rule.
 */

const RECENT = "2026-09-25T09:00:00.000Z";
const MB_A = "mb-a";
const MB_B = "mb-b";
let seq = 0;

function msg(id: string, mailboxId: string, from: string): EngineMessage {
  return {
    id, accountId: "acct", mailboxId, threadId: null, messageIdHeader: null, subject: `s ${id}`,
    from: { name: null, address: from }, to: [], cc: [], date: RECENT, folder: "ohmail/News", snippet: "",
    unread: true, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: RECENT,
  };
}

function rule(id: string, kind: "sender" | "domain", match: string, priority: number): RuleDTO {
  return {
    id, kind, match, destination: "ohmail/News", priority, provenance: "manual", enabled: true,
    subjectContains: null, bodyContains: null,
    stats: { hits: 0, lastHitAt: null, demotions: 0 }, createdAt: RECENT, updatedAt: RECENT,
  } as RuleDTO;
}

function profile(rules: RuleDTO[]): MailboxProfileEntity {
  return { mailboxId: MB_B, rules, asOf: RECENT, from: { kind: "local", name: "Host", since: null }, updatedAt: RECENT };
}

async function mirror(changes: Array<{ type: string; id: string; entity: unknown }>): Promise<MemoryMirrorStore> {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges(changes.map((c) => ({ ...c, op: "create", seq: ++seq, updatedAt: RECENT })) as SyncChange[]);
  return store;
}

const m = (x: EngineMessage) => ({ type: "message", id: x.id, entity: x });
const r = (x: RuleDTO) => ({ type: "rule", id: x.id, entity: x });
const p = (x: MailboxProfileEntity) => ({ type: "mailbox_profile", id: x.mailboxId, entity: x });

describe("the domain card under each mailbox's organizer", () => {
  const letterA = msg("a1", MB_A, "sam@vendor.test");
  const letterB = msg("b1", MB_B, "bea@vendor.test");
  const localDomain = rule("domain", "domain", "vendor.test", 0);
  const beaRule = rule("profile:mb-b:0", "sender", "bea@vendor.test", 1);
  const inPlay = (store: MemoryMirrorStore, subject: EngineMessage[]) =>
    rulesInPlay({ reader: store, placeOf: new Map(), subject, scope: "domain", match: "vendor.test" });

  it("a read mailbox's own sender rule counts inside, not under the local domain rule", async () => {
    const store = await mirror([m(letterA), m(letterB), r(localDomain), p(profile([beaRule]))]);
    const out = inPlay(store, [letterA, letterB]);
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]!.rules.map((x) => x.id)).toEqual(["domain"]);
    expect(out.lines[0]!.count).toBe(1);
    expect(out.inside).toEqual({ senders: 1, count: 1, places: [{ place: "ohmail/News", senders: 1, count: 1 }] });
  });

  it("a matching domain rule on the read mailbox merges into the one line", async () => {
    const store = await mirror([m(letterA), m(letterB), r(localDomain), p(profile([beaRule, rule("profile:mb-b:1", "domain", "vendor.test", 1)]))]);
    const out = inPlay(store, [letterA, letterB]);
    expect(out.lines).toHaveLength(1);
    expect(new Set(out.lines[0]!.rules.map((x) => x.id))).toEqual(new Set(["domain", "profile:mb-b:1"]));
    expect(out.lines[0]!.count).toBe(2);
    expect(out.inside).toBeNull();
  });

  it("a subject only the local rules judge keeps one count under the local rule", async () => {
    const store = await mirror([m(letterA), r(localDomain)]);
    const out = inPlay(store, [letterA]);
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]!.rules.map((x) => x.id)).toEqual(["domain"]);
    expect(out.lines[0]!.count).toBe(1);
    expect(out.inside).toBeNull();
  });
});