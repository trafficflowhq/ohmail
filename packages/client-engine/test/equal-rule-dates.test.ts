import type { MailboxProfileEntity, RuleEntity as RuleDTO } from "@ohmail/wire";
import { afterEach, describe, expect, it, vi } from "vitest";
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

function fourRules(): RuleDTO[] {
  return [rule("a", 1), rule("b", 2), rule("c", 3), rule("d", 4)];
}

describe("identical published rules parse no dates on the repeat", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses each final row's date once over three separate copies", () => {
    const single = rulesShown(readerOver([profileWith("mb-one", fourRules())]), {
      readerOnly: true, queued: [], applied: [], now: NOW,
    });
    const copies = [profileWith("mb-one", fourRules()), profileWith("mb-two", fourRules()), profileWith("mb-three", fourRules())];
    const parse = vi.spyOn(Date, "parse");
    let out;
    let parses = 0;
    try {
      out = rulesShown(readerOver(copies), { readerOnly: true, queued: [], applied: [], now: NOW });
      parses = parse.mock.calls.length;
    } finally {
      parse.mockRestore();
    }
    expect(out).toEqual(single);
    expect(parses).toBe(4);
  });

  it("keeps each profile's own date when only one copy changed one rule", () => {
    const first = fourRules();
    const second = fourRules();
    second[1]!.createdAt = new Date(Date.UTC(2026, 0, 7)).toISOString();
    const single = rulesShown(readerOver([profileWith("mb-one", [first[0]!, { ...first[1]!, createdAt: second[1]!.createdAt }, first[2]!, first[3]!])]), {
      readerOnly: true, queued: [], applied: [], now: NOW,
    });
    const out = rulesShown(readerOver([profileWith("mb-one", first), profileWith("mb-two", second)]), {
      readerOnly: true, queued: [], applied: [], now: NOW,
    });
    expect(out).toEqual(single);
    expect(first[1]!.createdAt).toBe(new Date(Date.UTC(2026, 0, 2)).toISOString());
  });
});