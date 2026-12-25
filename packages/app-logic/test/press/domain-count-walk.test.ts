/**
 * THE DOMAIN ESTIMATE AS ANOTHER SENDER GETS AN EXCEPTION: peers at the pressed domain gain and lose
 * their rules by random toggles, and the read-side estimate must track the count the card takes —
 * the estimate is "up to" whenever any peer of another stands at the domain, exact only at none.
 * Pure reads over explicit rules and a minimal subject; no engine, no dispatch.
 */
import { describe, expect, it } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import type { EngineMessage, RuleEntity } from "@ohmail/wire";
import { contactMoving, othersCount } from "../../src/press/contact-moving.js";
import type { ScreeningSubject, SenderScreening } from "../../src/press/sender-screening.js";

const STAMP = "2026-01-05T09:00:00.000Z";
const ADDRESS = "ada@example.test";
const DOMAIN = "example.test";

const INERT_READER = {
  get: () => undefined,
  list: () => [],
  entries: () => [],
  version: () => 0,
  stampOf: () => 0,
  stampExcept: () => 0,
} as EntityReader;

const SENDER = { key: ADDRESS, address: ADDRESS, domain: DOMAIN } as SenderScreening;

function rule(
  id: string,
  kind: "sender" | "domain",
  match: string,
  destination: RuleEntity["destination"],
  enabled: boolean,
): RuleEntity {
  return {
    id,
    kind,
    match,
    destination,
    subjectContains: null,
    bodyContains: null,
    enabled,
    priority: 0,
    provenance: "manual",
    stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

/** Three enabled peers would be three letters a domain press cannot promise to move. */
function peers(enabled: boolean): RuleEntity[] {
  return [
    rule("cedar-peer", "sender", "  Cedar@EXAMPLE.TEST  ", "ohmail/News", enabled),
    rule("dahlia-peer", "sender", "  Dahlia@EXAMPLE.TEST ", "ohmail/Receipts", enabled),
    rule("elder-peer", "sender", "  Elder@EXAMPLE.TEST  ", "ohmail/Screened", enabled),
  ];
}

/** Rules that are NOT peer exceptions: the subject's own row, a subdomain sender, a domain rule. */
function others(enabled: boolean): RuleEntity[] {
  return [
    rule("own-sender-rule", "sender", ADDRESS, "ohmail/News", enabled),
    rule("subdomain-sender-rule", "sender", "mail@sub.example.test", "ohmail/News", enabled),
    rule("whole-domain-rule", "domain", DOMAIN, "ohmail/News", enabled),
  ];
}

function letter(id: string, over: Partial<EngineMessage> = {}): EngineMessage {
  return {
    id,
    accountId: "account",
    mailboxId: "mailbox",
    threadId: null,
    from: { name: "Ada", address: ADDRESS },
    to: [{ name: "", address: "reader@example.test" }],
    cc: [],
    date: STAMP,
    folder: "ohmail/Screener",
    triage: null,
    ...over,
  } as EngineMessage;
}

const GATE_SUBJECT: ScreeningSubject = {
  messages: [letter("held-letter")],
  current: "screener",
  ruled: null,
  places: [{ place: "screener", count: 1 }],
  waiting: true,
  representativeId: "held-letter",
  senders: 1,
  placedSenders: 1,
};

const TWO_PLACE_SUBJECT: ScreeningSubject = {
  ...GATE_SUBJECT,
  messages: [
    letter("held-letter"),
    letter("placed-letter", { folder: "INBOX", physicalFolder: "INBOX", placeDecided: true }),
  ],
  places: [
    { place: "screener", count: 1 },
    { place: "history", count: 1 },
  ],
  waiting: false,
  representativeId: null,
};

function estimate(rules: readonly RuleEntity[], subject: ScreeningSubject) {
  return {
    others: othersCount(INERT_READER, rules, SENDER),
    moving: contactMoving(INERT_READER, subject, {
      seedId: null,
      makeRule: true,
      applyRetro: true,
      others: othersCount(INERT_READER, rules, SENDER),
    }),
  };
}

function walk(seed: number) {
  const on = new Set<string>();
  const rules: RuleEntity[] = [...peers(false), ...others(false)];

  function check(turn: number, subject: ScreeningSubject, moves: number, stays: number) {
    const label = `seed ${seed} turn ${turn}`;
    const { others: counted, moving } = estimate(rules, subject);
    expect(counted, `${label}: the count is the enabled peers`).toBe(on.size);
    expect(moving.moves, `${label}: moves`).toBe(moves);
    expect(moving.stays, `${label}: stays`).toBe(stays);
    expect(moving.exact, `${label}: exact only at no peers`).toBe(on.size === 0);
  }

  // all disabled to begin with
  check(0, GATE_SUBJECT, 1, 0);

  // enable peer one — deliberate red first: the estimate here is NOT exact
  for (const r of rules) if (r.id === "cedar-peer") r.enabled = true;
  on.add("cedar-peer");
  {
    const { others: counted, moving } = estimate(rules, GATE_SUBJECT);
    expect(counted).toBe(on.size);
    expect(moving.moves).toBe(1);
    expect(moving.stays).toBe(0);
    expect(moving.exact).toBe(false); // one peer stands, so the count is an "up to"
  }

  // disable peer one again
  for (const r of rules) if (r.id === "cedar-peer") r.enabled = false;
  on.delete("cedar-peer");
  check(1, GATE_SUBJECT, 1, 0);

  // twenty-four random toggles among the three peers, the subject, a subdomain sender, a domain rule
  const pool = rules;
  let s = seed >>> 0;
  for (let turn = 2; turn < 26; turn++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const picked = pool[s % pool.length]!;
    picked.enabled = !picked.enabled;
    if (picked.id.endsWith("-peer")) {
      if (picked.enabled) on.add(picked.id);
      else on.delete(picked.id);
    }
    check(turn, GATE_SUBJECT, 1, 0);
  }

  // end with all peers off and the non-peer rules on
  for (const r of rules) {
    const isPeer = r.id.endsWith("-peer");
    r.enabled = !isPeer;
    if (isPeer) on.delete(r.id);
  }
  check(26, GATE_SUBJECT, 1, 0);

  // a second letter placed by hand in one place each: still one move, one stays, never exact
  const { others: counted, moving } = estimate(rules, TWO_PLACE_SUBJECT);
  expect(counted).toBe(0);
  expect(moving.moves).toBe(1);
  expect(moving.stays).toBe(1);
  expect(moving.exact).toBe(false);
}

describe("the domain estimate as another sender gets an exception", () => {
  it("walks the peer rules and keeps the estimate honest", () => {
    walk(81);
    walk(82);
  });
});
