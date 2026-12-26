import type { RuleEntity as RuleDTO } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { rulesList } from "../src/selectors.js";
import type { EntityReader } from "../src/store.js";

const UPDATED = "2026-01-02T00:00:00.000Z";

function rule(id: string, createdAt: string): RuleDTO {
  return {
    id, kind: "domain", match: `${id}.invalid`, priority: 0,
    destination: "INBOX", provenance: "manual",
    enabled: true, stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt, updatedAt: UPDATED,
  };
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

describe("the rules list keeps newer rules first across an unreadable creation date", () => {
  it("puts the newest dated rule on top and drops an unreadable one to the no-date floor", () => {
    const rules = [
      rule("a", "2025-01-01T00:00:00.000Z"),
      rule("b", "not a date"),
      rule("c", "2026-01-01T00:00:00.000Z"),
    ];
    expect(rulesList(readerOver(rules)).map((r) => r.id)).toEqual(["c", "a", "b"]);
  });

  it("reads an unreadable date the same as an absent one", () => {
    const rules = [rule("a", ""), rule("z", "garbage")];
    expect(rulesList(readerOver(rules)).map((r) => r.id)).toEqual(["z", "a"]);
  });

  it("keeps the descending id order when the dates are equal", () => {
    const rules = [rule("a", "2025-01-01T00:00:00.000Z"), rule("b", "2025-01-01T00:00:00.000Z")];
    expect(rulesList(readerOver(rules)).map((r) => r.id)).toEqual(["b", "a"]);
  });
});