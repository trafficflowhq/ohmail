/**
 * A sender rule filing where a domain twin already files must not lose to a losing sibling twin:
 * the winner the page acts on for the domain is what the sender is compared against, and a twin
 * filing elsewhere cannot be the reason the sender loses. Pure reads over the rule shape.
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

describe("a sender beside the winning domain twin", () => {
  it("loses only to the winning place, so a losing twin cannot outrank it", () => {
    // The twins share one key; the acting winner files where the sender files.
    const sender = manualRule("sender-one", "sender", "p@team.example", "ohmail/News", 2, true);
    const toNews = manualRule("twin-news", "domain", "team.example", "ohmail/News", 4, true);
    const toReceipts = manualRule("twin-receipts", "domain", "team.example", "ohmail/Receipts", 3, true);
    const orders = [
      [sender, toNews, toReceipts],
      [sender, toReceipts, toNews],
    ];
    for (const list of orders) {
      const domains = list.filter((r) => r.kind === "domain");
      expect(
        actingRules(domains).shown.map((r) => r.id),
        `order ${list.map((r) => r.id).join(", ")}`,
      ).toEqual(["twin-news"]);
      expect(outrankOf(sender, list), `order ${list.map((r) => r.id).join(", ")}`).toBeNull();
    }
  });

  it("still names the twin filing elsewhere when it is the only domain row", () => {
    const sender = manualRule("sender-two", "sender", "p@team.example", "ohmail/News", 2, true);
    const toReceipts = manualRule("twin-receipts", "domain", "team.example", "ohmail/Receipts", 3, true);
    expect(outrankOf(sender, [sender, toReceipts])).toEqual({
      kind: "outranked",
      domain: "team.example",
      place: "ohmail/Receipts",
    });
  });
});
