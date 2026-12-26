/**
 * A preview must ask the router only about mail the rule itself claims: the sender check first
 * skips the whole ranking for mail no sender rule of this rule's match could ever name.
 */
import type { EngineMessage, Folder, RuleEntity as RuleDTO } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import * as audit from "../src/press/sender-audit.js";
import { rulePastMail } from "../src/press/rule-past-mail.js";

const rule = (over: Partial<RuleDTO> = {}): RuleDTO => ({
  id: "r-1",
  kind: "sender",
  match: "one@alpha.example.test",
  destination: "ohmail/News",
  priority: 0,
  provenance: "promoted",
  enabled: true,
  stats: { hits: 0, lastHitAt: null, demotions: 0 },
  createdAt: "2026-09-12T10:00:00.000Z",
  updatedAt: "2026-09-12T10:00:00.000Z",
  ...over,
});

const msg = (id: string, address: string): EngineMessage =>
  ({
    id,
    from: { name: "S", address },
    to: [],
    cc: [],
    subject: "hello",
    snippet: "",
    date: "2026-09-12T08:00:00.000Z",
    folder: "ohmail/News",
    flags: [],
  }) as unknown as EngineMessage;

const FIRST: Folder = "INBOX";

describe("rulePastMail asks the router only for the rule's own correspondence", () => {
  const base = rule();
  const second = rule({ id: "r-2", kind: "domain", match: "beta.example.test" });
  const third = rule({ id: "r-3", match: "three@gamma.example.test" });
  const rules: RuleDTO[] = [base, second, third];
  const rows: EngineMessage[] = [
    msg("m-1", "one@alpha.example.test"),
    msg("m-2", "post@beta.example.test"),
    msg("m-3", "three@gamma.example.test"),
  ];

  it("asks the router about the previewed rule's mail only, and trusts the press-time entry", () => {
    const spy = vi.spyOn(audit, "routedRule");
    try {
      expect(rulePastMail(base, rules, rows, FIRST)).toBe(1);
      expect(spy.mock.calls.map(([, m]) => (m as EngineMessage).id)).toEqual(["m-1"]);
      spy.mockClear();
      const listed = [rule({ id: "r-1", kind: "domain", match: "beta.example.test" })];
      expect(rulePastMail(base, listed, rows, FIRST)).toBe(1);
      expect(spy.mock.calls.map(([, m]) => (m as EngineMessage).id)).toEqual(["m-2"]);
    } finally {
      spy.mockRestore();
    }
  });
});
