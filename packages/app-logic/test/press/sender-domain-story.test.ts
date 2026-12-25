/**
 * THE PRECEDENCE A SENDER RULE SHOWS FOLLOWS ITS DOMAIN RULE: every revisit of the rules page after
 * the domain rule is paused, retargeted, re-prioritised or toggled must read the new precedence,
 * or the page keeps telling the sender's owner a lift that no longer holds. Pure reads over the
 * mirror's own rule shape — no engine, no server.
 */
import { describe, expect, it } from "vitest";
import type { RuleEntity } from "@ohmail/wire";
import { outrankOf } from "../../src/press/rules-standing.js";

const STAMP = "2026-01-05T09:00:00.000Z";

function manualRule(
  id: string,
  kind: "sender" | "domain",
  match: string,
  destination: RuleEntity["destination"],
  priority: number,
  enabled: boolean,
): RuleEntity {
  return {
    id,
    kind,
    match,
    destination,
    priority,
    provenance: "manual",
    enabled,
    stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

function drawFrom(seed: number) {
  let s = seed >>> 0;
  return (n: number): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * n);
  };
}

/** What the page should say: null whenever no live domain rule at another place covers the sender. */
function expectedFor(
  senderOn: boolean,
  domainOn: boolean,
  domainPriority: number,
  domainPlace: RuleEntity["destination"],
): { kind: "outranked" | "outranks"; domain: string; place: string } | null {
  if (!senderOn || !domainOn || domainPlace === "INBOX") return null;
  return {
    kind: domainPriority > 2 ? "outranked" : "outranks",
    domain: "team.example",
    place: "ohmail/News",
  };
}

function story(seed: number) {
  const draw = drawFrom(seed);
  let senderOn = true;
  let domainOn = true;
  let domainPriority = 3;
  let domainPlace: RuleEntity["destination"] = "ohmail/News";

  const read = (label: string, want: ReturnType<typeof expectedFor>) => {
    // New records every read, and the list order varies: the answer must not depend on either.
    const sender = manualRule("sender-one", "sender", "p@team.example", "INBOX", 2, senderOn);
    const domain = manualRule("domain-one", "domain", "team.example", domainPlace, domainPriority, domainOn);
    const other = manualRule("domain-other", "domain", "other.example", "ohmail/News", 9, true);
    const list = draw(2) ? [sender, domain, other] : [other, domain, sender];
    expect(outrankOf(sender, list), label).toEqual(want);
  };

  read(`seed ${seed}: opening`, { kind: "outranked", domain: "team.example", place: "ohmail/News" });
  domainPriority = 2;
  read(`seed ${seed}: domain lowered`, { kind: "outranks", domain: "team.example", place: "ohmail/News" });
  domainOn = false;
  read(`seed ${seed}: domain paused`, null);

  for (let step = 1; step <= 24; step += 1) {
    const turn = draw(4);
    if (turn === 0) senderOn = !senderOn;
    else if (turn === 1) domainOn = !domainOn;
    else if (turn === 2) domainPriority = 1 + draw(4);
    else domainPlace = domainPlace === "INBOX" ? "ohmail/News" : "INBOX";
    read(`seed ${seed} step ${step}`, expectedFor(senderOn, domainOn, domainPriority, domainPlace));
  }
}

describe("the sender rule read as its domain rule changes", () => {
  it("tells the same story at seed 91 across twenty-four visits", () => story(91));
  it("tells the same story at seed 92 across twenty-four visits", () => story(92));
});
