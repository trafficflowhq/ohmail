import type { MailboxProfileEntity, RuleEntity as RuleDTO } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { rulesShown } from "../src/rules-shown.js";
import type { EntityReader } from "../src/store.js";

const AS_OF = "2026-01-01T00:00:00.000Z";
const NOW = new Date("2026-02-01T00:00:00.000Z");

function rule(id: string, day: number): RuleDTO {
  return {
    id, kind: "domain", match: `${id}.invalid`, priority: 0,
    destination: "INBOX", provenance: "manual",
    enabled: true, stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: new Date(Date.UTC(2026, 0, day)).toISOString(), updatedAt: AS_OF,
  };
}

function readerOver(profile: MailboxProfileEntity): EntityReader {
  return {
    get: () => undefined,
    list: <T>(type: string): T[] => (type === "mailbox_profile" ? [profile] as T[] : []),
    entries: () => [],
    version: () => 0,
    stampOf: () => 0,
    stampExcept: () => 0,
  };
}

function profileWith(rules: RuleDTO[]): MailboxProfileEntity {
  return {
    mailboxId: "mb-01", rules, asOf: AS_OF,
    from: { kind: "local", name: null, since: null }, updatedAt: AS_OF, applied: [],
  };
}

const shown = (rules: RuleDTO[]) =>
  rulesShown(readerOver(profileWith(rules)), { readerOnly: true, queued: [], applied: [], now: NOW });

describe("opening published rules parses each date once", () => {
  it("counts date parses over eight shuffled rules", () => {
    const rows = [
      rule("a", 2), rule("b", 7), rule("c", 1), rule("d", 5),
      rule("e", 4), rule("f", 8), rule("g", 3), rule("h", 6),
    ];
    const parse = Date.parse;
    let calls = 0;
    Date.parse = (value: string) => { calls += 1; return parse.call(Date, value); };
    try {
      const out = shown(rows);
      expect(out.source).toBe("published");
      expect(out.rules.map((r) => r.match.charAt(0))).toEqual(["f", "b", "h", "d", "e", "g", "a", "c"]);
      expect(calls).toBeLessThanOrEqual(8);
    } finally {
      Date.parse = parse;
    }
  });

  it("breaks equal dates by descending held id without touching the source rows", () => {
    const rows = [rule("a", 5), rule("b", 5)];
    expect(shown(rows).rules.map((r) => r.match.charAt(0))).toEqual(["b", "a"]);
    expect(rows.map((r) => r.id)).toEqual(["a", "b"]);
  });
});