import type { Folder, RuleEntity as RuleDTO } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { rulesList, storedRuleDestination } from "../src/selectors.js";
import type { EntityReader } from "../src/store.js";

const COUNT = 5000;

function rows(): RuleDTO[] {
  const out: RuleDTO[] = [];
  for (let i = 0; i < COUNT; i++) {
    const createdAt = new Date(1750000000000 + 86400000 * ((i * 137) % 365)).toISOString();
    out.push({
      id: String(i), kind: "sender", match: `rule-${i}@example`, priority: 0,
      destination: (i % 5 ? "INBOX" : "ohmail/Reads") as Folder, provenance: "manual",
      enabled: true, stats: { hits: 0, lastHitAt: null, demotions: 0 },
      createdAt, updatedAt: createdAt,
    });
  }
  return out;
}

function readerOver(rules: RuleDTO[]): EntityReader {
  return {
    get: () => undefined,
    list: <T>(type: string): T[] => (type === "rule" ? (rules as T[]) : []),
    entries: () => [],
    version: () => 0,
    stampOf: () => 0,
    stampExcept: () => 0,
  };
}

/** The old comparator over a copy, with the legacy News spelling mapped to the canonical one. */
function expectedOf(rules: RuleDTO[]): RuleDTO[] {
  return rules
    .map((r) => ({ ...r, destination: (r.destination === "ohmail/Reads" ? "ohmail/News" : r.destination) as Folder }))
    .sort((a, b) => {
      const ta = Date.parse(a.createdAt);
      const tb = Date.parse(b.createdAt);
      if (ta !== tb) return tb - ta;
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    });
}

describe("the local rules list parses each rule's creation date once", () => {
  it("parses no more times than there are rules and still returns the exact rows", () => {
    const rules = rows();
    const expected = expectedOf(rules);
    const realParse = Date.parse;
    const dateCtor = Date as { parse: (s: string) => number };
    let calls = 0;
    let listed: RuleDTO[] = [];
    try {
      dateCtor.parse = (value: string) => { calls += 1; return realParse(value); };
      listed = rulesList(readerOver(rules));
    } finally {
      dateCtor.parse = realParse;
    }
    expect(calls).toBeLessThanOrEqual(COUNT);
    expect(listed).toEqual(expected);
  });

  it("hands back the stored spelling and the untouched input object", () => {
    const rules = rows();
    const listed = rulesList(readerOver(rules));
    const legacy = listed.find((r) => r.id === "0");
    expect(legacy).toBeDefined();
    if (legacy) expect(storedRuleDestination(legacy)).toBe("ohmail/Reads");
    const plain = listed.find((r) => r.id === "1");
    expect(plain).toBeDefined();
    if (plain) expect(plain).toBe(rules[1]);
  });
});