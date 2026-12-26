/**
 * AN INERT DOMAIN RULE MUST NOT BE NAMED AS THE REASON AN ADDRESS RULE LOSES: a rule allowing
 * everyone at a shared provider decides nobody's mail (the router refuses it), so `outrankOf` must
 * look past it to the rules that can actually decide. Pure read, no engine.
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

describe("an inert domain rule at a shared provider", () => {
  it("is not the reason the sender rule loses", () => {
    const sender = manualRule("sender-one", "sender", ["p", "web.de"].join("@"), "INBOX", 2, true);
    const toNews = manualRule("twin-news", "domain", "web.de", "ohmail/News", 4, true);
    expect(outrankOf(sender, [toNews])).toBeNull();

    const toScreened = manualRule("twin-screened", "domain", "web.de", "ohmail/Screened", 3, true);
    expect(outrankOf(sender, [toNews, toScreened])).toEqual({
      kind: "outranked",
      domain: "web.de",
      place: "ohmail/Screened",
    });
  });

  it("a screening rule alone still says outranked", () => {
    const sender = manualRule("sender-one", "sender", ["p", "web.de"].join("@"), "INBOX", 2, true);
    const toScreened = manualRule("twin-screened", "domain", "web.de", "ohmail/Screened", 3, true);
    expect(outrankOf(sender, [toScreened])).toEqual({
      kind: "outranked",
      domain: "web.de",
      place: "ohmail/Screened",
    });
  });
});
