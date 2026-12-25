/**
 * THE PLACE AN OUTRANKED SENDER RULE IS SHOWN MUST BE THE PLACE THE ROUTER WOULD ACT: when two
 * enabled domain rules cover the same sender at equal priority, `outrankOf` and `actingRules` must
 * name the same twin regardless of the order the list arrived in. Pure reads over the mirror's own
 * rule shape — no engine, no server.
 */
import { describe, expect, it } from "vitest";
import type { RuleEntity } from "@ohmail/wire";
import { actingRules, outrankOf } from "../../src/press/rules-standing.js";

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

describe("an address rule outranked by tied domain rules", () => {
  it("names the same winning place whatever order the twins arrive in", () => {
    // Screened denies where News allows: the router runs the deny twin, so the page must say Screened.
    const sender = manualRule("sender-one", "sender", "p@team.example", "INBOX", 2, true);
    const toNews = manualRule("twin-news", "domain", "team.example", "ohmail/News", 3, true);
    const toScreened = manualRule("twin-screened", "domain", "team.example", "ohmail/Screened", 3, true);
    const acting = actingRules([toNews, toScreened]).shown;
    expect(acting.map((r) => r.id)).toEqual(["twin-screened"]);

    const orders = [
      [sender, toNews, toScreened],
      [toScreened, sender, toNews],
      [toNews, toScreened, sender],
      [toScreened, toNews, sender],
    ];
    for (const list of orders) {
      const want = { kind: "outranked", domain: "team.example", place: "ohmail/Screened" };
      expect(outrankOf(sender, list), `order ${list.map((r) => r.id).join(", ")}`).toEqual(want);
    }
  });

  it("follows the higher priority to the raised twin", () => {
    const sender = manualRule("sender-one", "sender", "p@team.example", "INBOX", 2, true);
    const toNews = manualRule("twin-news", "domain", "team.example", "ohmail/News", 4, true);
    const toScreened = manualRule("twin-screened", "domain", "team.example", "ohmail/Screened", 3, true);
    expect(outrankOf(sender, [sender, toNews, toScreened])).toEqual({
      kind: "outranked",
      domain: "team.example",
      place: "ohmail/News",
    });
  });

  it("breaks an equal-priority allow tie by the same rule the page acts on", () => {
    const sender = manualRule("sender-one", "sender", "p@team.example", "INBOX", 2, true);
    const toNews = manualRule("a-news", "domain", "team.example", "ohmail/News", 3, true);
    const toReceipts = manualRule("b-receipts", "domain", "team.example", "ohmail/Receipts", 3, true);
    const winner = actingRules([toReceipts, toNews]).shown;
    expect(winner.map((r) => r.id)).toEqual(["a-news"]);
    // Receipts listed first; the win must still be the News twin, by the rule the page runs.
    const got = outrankOf(sender, [sender, toReceipts, toNews]);
    expect(got).toEqual({ kind: "outranked", domain: "team.example", place: "ohmail/News" });
    expect(got).not.toBeNull();
    expect(got && got.place).toBe(winner[0]!.destination);
  });
});
