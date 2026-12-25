import type { Folder, MailboxProfileEntity, RuleEntity as RuleDTO } from "@ohmail/wire";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { MemoryMirrorStore, rulesShown, type SyncChange } from "@ohmail/client-engine";
import * as twins from "../src/rule-twins.js";

/**
 * OPENING THE PUBLISHED RULES WITH MANY APPLIED PRESSES. Each press whose request id the copy's
 * `applied` list does not name holds its key. The old shape scanned the whole profile per press to
 * find twins; the request-id branch needs no scan at all. These tests count `ruleKeyOf` calls
 * (spied, real implementation kept) with and without presses on the same profile.
 */

const NOW = new Date("2026-09-26T08:00:00.000Z");
const RECENT = "2026-09-25T09:00:00.000Z";
const DECIDED = "2026-09-26T07:30:00.000Z";
const READ = "mb-pub";
let seq = 0;

function rule(id: string, match: string, destination: Folder): RuleDTO {
  return {
    id, kind: "sender", match, destination, priority: 0, provenance: "manual", enabled: true,
    subjectContains: null, bodyContains: null,
    stats: { hits: 0, lastHitAt: null, demotions: 0 }, createdAt: RECENT, updatedAt: RECENT,
  } as RuleDTO;
}

function profile(mailboxId: string, rules: RuleDTO[], applied: string[] | null): MailboxProfileEntity {
  return { mailboxId, rules, asOf: RECENT, from: { kind: "local", name: "Host", since: null }, updatedAt: RECENT, applied };
}

async function mirror(changes: Array<{ type: string; id: string; entity: unknown }>): Promise<MemoryMirrorStore> {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges(changes.map((c) => ({ ...c, op: "create", seq: ++seq, updatedAt: RECENT })) as SyncChange[]);
  return store;
}

const p = (x: MailboxProfileEntity) => ({ type: "mailbox_profile", id: x.mailboxId, entity: x });

const senderOf = (i: number) => `sender-${String(i + 1).padStart(2, "0")}@pub.test`;
const keyOf = (i: number) => ({ kind: "sender" as const, match: senderOf(i), subjectContains: null, bodyContains: null });
const newsRules = (n: number, tag: string) =>
  Array.from({ length: n }, (_, i) => rule(`${tag}:${i}`, senderOf(i), "ohmail/News"));
const press = (i: number, destination = "INBOX", requestId = `ask-${i}`, decidedAt = DECIDED) => ({
  requestId, kind: "rule.update", mailboxId: READ, decidedAt, resolvedAt: DECIDED,
  target: { rule: keyOf(i), destination },
});
const asSeen = (store: MemoryMirrorStore, applied: ReturnType<typeof press>[], now = NOW) =>
  rulesShown(store, { readerOnly: true, queued: [], applied, now }).rules.map((r) => `${r.match}=${r.destination}`).sort();
const presses = Array.from({ length: 20 }, (_, i) => press(i));

const keys = vi.spyOn(twins, "ruleKeyOf");
afterAll(() => keys.mockRestore());
afterEach(() => keys.mockClear());

describe("presses over a published copy", () => {
  it("twenty presses on twenty rules hold every key without one profile scan per press", async () => {
    const rules = newsRules(20, "pub");
    const store = await mirror([p(profile(READ, rules, []))]);
    rulesShown(store, { readerOnly: true, queued: [], applied: [], now: NOW });
    const quiet = keys.mock.calls.length;
    keys.mockClear();
    const shown = rulesShown(store, { readerOnly: true, queued: [], applied: presses, now: NOW });
    expect(shown.source).toBe("published");
    expect(shown.rules.map((r) => `${r.match}=${r.destination}`).sort())
      .toEqual(rules.map((r) => `${r.match}=INBOX`).sort());
    expect(keys.mock.calls.length - quiet, "presses cost more than a key each").toBeLessThanOrEqual(40);
  });

  it("sixteen drawn subsets of the request ids retarget exactly the unnamed ones", async () => {
    const rules = newsRules(20, "pub");
    let s = 176;
    const next = () => (s = (s * 16807) % 2147483647);
    for (let draw = 0; draw < 16; draw++) {
      const named = Array.from({ length: 20 }, () => next() % 2 === 0);
      const applied = rules.map((r, i) => (named[i] ? `ask-${i}` : null)).filter((x): x is string => x !== null);
      const store = await mirror([p(profile(READ, rules, applied))]);
      expect(asSeen(store, presses), `draw ${draw + 1}`)
        .toEqual(rules.map((r, i) => `${r.match}=${named[i] ? "ohmail/News" : "INBOX"}`).sort());
    }
  });

  it("at its bound of request ids nothing is held, however they read", async () => {
    const rules = newsRules(20, "pub");
    const filler = Array.from({ length: 1000 }, (_, i) => `fill-${i}`);
    const store = await mirror([p(profile(READ, rules, filler))]);
    expect(asSeen(store, presses)).toEqual(rules.map((r) => `${r.match}=ohmail/News`).sort());
  });

  it("an older copy without a list: a disagreeing press holds, an agreeing one and an old press do not", async () => {
    const store = await mirror([p(profile(READ, newsRules(20, "pub"), null))]);
    const held = asSeen(store, [press(0)]);
    expect(held.filter((x) => x.endsWith("=INBOX"))).toEqual([`${senderOf(0)}=INBOX`]);
    const agreeing = await mirror([p(profile(READ, newsRules(20, "pub").map((r) => ({ ...r, destination: "INBOX" as Folder })), null))]);
    expect(asSeen(agreeing, [press(0)])).toEqual(newsRules(20, "pub").map((r) => `${r.match}=INBOX`).sort());
    const old = new Date(NOW.getTime() - 24 * 3600_000).toISOString();
    expect(asSeen(store, [press(0, "INBOX", "ask-0", old)])).toEqual(newsRules(20, "pub").map((r) => `${r.match}=ohmail/News`).sort());
  });

  it("the long profile: presses cost no more than a handful of keys", async () => {
    const store = await mirror([p(profile(READ, newsRules(5_000, "long"), []))]);
    rulesShown(store, { readerOnly: true, queued: [], applied: [], now: NOW });
    const quiet = keys.mock.calls.length;
    keys.mockClear();
    const shown = rulesShown(store, { readerOnly: true, queued: [], applied: presses, now: NOW });
    expect(shown.rules.filter((r) => r.destination === "INBOX")).toHaveLength(20);
    expect(keys.mock.calls.length - quiet, "presses scanned the long profile").toBeLessThanOrEqual(40);
  });
});