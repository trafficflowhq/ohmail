import type { MailboxProfileEntity, RuleEntity as RuleDTO } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { rulesShown } from "../src/rules-shown.js";
import type { EntityReader } from "../src/store.js";

const AS_OF = "2026-01-01T00:00:00.000Z";
const NOW = new Date("2026-02-01T00:00:00.000Z");

function rule(id: string, day: number, enabled = true): RuleDTO {
  return {
    id, kind: "domain", match: `${id}.invalid`, priority: 0,
    destination: "INBOX", provenance: "manual",
    enabled, stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: new Date(Date.UTC(2026, 0, day)).toISOString(), updatedAt: AS_OF,
  };
}

function readerOver(profiles: MailboxProfileEntity[]): EntityReader {
  return {
    get: () => undefined,
    list: <T>(type: string): T[] => (type === "mailbox_profile" ? profiles as T[] : []),
    entries: () => [],
    version: () => 0,
    stampOf: () => 0,
    stampExcept: () => 0,
  };
}

function profileWith(mailboxId: string, rules: RuleDTO[]): MailboxProfileEntity {
  return {
    mailboxId, rules, asOf: AS_OF,
    from: { kind: "local", name: null, since: null }, updatedAt: AS_OF, applied: [],
  };
}

const DAY_1 = "2026-01-01T00:00:00.000Z";
const DAY_4 = "2026-01-04T00:00:00.000Z";
const DAY_7 = "2026-01-07T00:00:00.000Z";

describe("a repeated rule keeps its newest position across mailboxes", () => {
  it("lists a twin of two profiles once, at the newest of the two dates, in either profile order", () => {
    const aOnFirst = rule("a", 1);
    const aOnLast = rule("a", 7);
    const b = rule("b", 4);
    const first = profileWith("mb-one", [aOnFirst, b]);
    const second = profileWith("mb-two", [aOnLast]);
    for (const profiles of [[first, second], [second, first]]) {
      const out = rulesShown(readerOver(profiles), { readerOnly: true, queued: [], applied: [], now: NOW });
      expect(out.rules.map((r) => r.match)).toEqual(["a.invalid", "b.invalid"]);
      expect(out.rules[0]?.createdAt).toBe(DAY_7);
    }
    expect(aOnFirst.createdAt).toBe(DAY_1);
  });

  it("keeps the differing twins apart, each with its own date and enabled flag, and the second between them", () => {
    const aOnFirst = rule("a", 1, false);
    const aOnLast = rule("a", 7);
    const b = rule("b", 4);
    const profiles = [profileWith("mb-one", [aOnFirst, b]), profileWith("mb-two", [aOnLast])];
    const out = rulesShown(readerOver(profiles), { readerOnly: true, queued: [], applied: [], now: NOW });
    const as = out.rules.filter((r) => r.match === "a.invalid");
    expect(as.map((r) => [r.createdAt, r.enabled])).toEqual([[DAY_7, true], [DAY_1, false]]);
    expect(out.rules.map((r) => r.match)).toEqual(["a.invalid", "b.invalid", "a.invalid"]);
  });
});