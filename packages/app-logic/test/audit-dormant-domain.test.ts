/**
 * A dormant domain rule — an enabled rule on a shared provider that can only file into the Inbox —
 * admits nobody, so the explanation loop must not name it: the router skips it before ranking, and
 * the same rule shape that holds mail back at the gate still names everyone at the domain.
 */
import type { EngineMessage, RuleEntity as RuleDTO } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { routedRule } from "../src/press/sender-audit.js";

const rule = (over: Partial<RuleDTO> = {}): RuleDTO => ({
  id: "legacy",
  kind: "domain",
  match: "gmail.com",
  destination: "INBOX",
  priority: 0,
  provenance: "manual",
  enabled: true,
  stats: { hits: 0, lastHitAt: null, demotions: 0 },
  createdAt: "2026-09-12T10:00:00.000Z",
  updatedAt: "2026-09-12T10:00:00.000Z",
  ...over,
});

const msg = (): EngineMessage =>
  ({
    id: "m-1",
    from: { name: "S", address: ["someone", "gmail.com"].join("@") },
    to: [],
    cc: [],
    subject: "hello",
    snippet: "",
    date: "2026-09-12T08:00:00.000Z",
    folder: "INBOX",
    flags: [],
  }) as unknown as EngineMessage;

describe("routedRule over a dormant domain rule", () => {
  it("names no rule for an allow-shaped domain rule on a shared provider", () => {
    expect(routedRule([rule()], msg())).toBeNull();
  });

  it("names that same rule once it holds mail back at the gate", () => {
    const denier = rule({ destination: "ohmail/Screened" });
    expect(routedRule([denier], msg())).toBe(denier);
  });
});
