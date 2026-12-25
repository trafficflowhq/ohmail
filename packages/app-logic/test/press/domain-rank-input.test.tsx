/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { RuleEntity } from "@ohmail/wire";
import { useRuleDescriptions } from "../../src/press/rule-descriptions.js";
import * as standing from "../../src/press/rules-standing.js";
import type { RuleWords } from "../../src/press/rule-management.js";

/** The page's words, answered with the key — enough for factsOf to shape a row. */
const words: RuleWords = (key) => key;
const stamp = "2026-01-01T00:00:00.000Z";

const rule = (over: Partial<RuleEntity> & Pick<RuleEntity, "id" | "kind" | "match">): RuleEntity => ({
  destination: "INBOX",
  priority: 0,
  provenance: "manual",
  enabled: true,
  stats: { hits: 0, lastHitAt: null, demotions: 0 },
  createdAt: stamp,
  updatedAt: stamp,
  ...over,
});

// Held before any spy goes in, so a reference answer is the un-spied function's own.
const real = standing.outrankOf;

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

it("the rank of every row is fed the domain rows alone, in the list's order", () => {
  const spy = vi.spyOn(standing, "outrankOf");
  const domains = Array.from({ length: 30 }, (_, i) =>
    rule({ id: `domain-row-${i}`, kind: "domain", match: `site-${i}.example`, destination: "ohmail/News" }),
  );
  const senders = Array.from({ length: 2970 }, (_, i) =>
    rule({
      id: `sender-row-${i}`,
      kind: "sender",
      match: `box-${i}@site-${i % 30}.example`,
      priority: i % 4,
      destination: "INBOX",
    }),
  );
  // Domains interleaved among the senders, each ahead of the senders of its domain.
  const allRules: RuleEntity[] = [];
  domains.forEach((d, i) => {
    allRules.push(d);
    allRules.push(...senders.slice(i * 99, i * 99 + 99));
  });

  const { result } = renderHook(() => useRuleDescriptions(allRules, [], [], false, words));
  for (const row of result.current.rules) result.current.factsOf(row);

  expect(result.current.rules).toHaveLength(3000);
  expect(spy).toHaveBeenCalled();
  for (const call of spy.mock.calls) expect(call[1]).toEqual(domains);
});

it("each row keeps the whole list's rank before and after a domain joins and leaves", () => {
  vi.spyOn(standing, "outrankOf");
  let s = 178;
  const draw = () => (s = (s * 16807) % 2147483647);
  const pick = <T,>(xs: readonly T[]): T => xs[draw() % xs.length] as T;
  const names = ["Mixed.Example", " pad.example ", "Plain.Example", "other.example", "MIXED.example"];
  const places = ["INBOX", "ohmail/News", "ohmail/Receipts"] as const;

  for (let set = 0; set < 24; set++) {
    const rows: RuleEntity[] = [];
    const domainName = pick(names);
    const tiedName = pick(names);
    // Ties on the same key and domain, some domains paused, mixed case and spaces in the match.
    rows.push(
      rule({
        id: `set-${set}-domain`,
        kind: "domain",
        match: domainName,
        priority: draw() % 4,
        destination: pick(places),
        enabled: draw() % 5 !== 0,
      }),
      rule({
        id: `set-${set}-twin`,
        kind: "domain",
        match: tiedName,
        priority: draw() % 4,
        destination: pick(places),
        enabled: draw() % 5 !== 0,
      }),
    );
    for (let i = 0; i < 3; i++) {
      rows.push(
        rule({
          id: `set-${set}-sender-${i}`,
          kind: "sender",
          match: ` box-${i}@${i % 2 === 0 ? domainName : tiedName} `,
          priority: draw() % 4,
          destination: pick(places),
          enabled: draw() % 6 !== 0,
        }),
      );
    }
    // Noise: a sender whose domain has no row, and a rule of another kind.
    rows.push(
      rule({ id: `set-${set}-lonely`, kind: "sender", match: "box@far.example", priority: draw() % 4 }),
      rule({ id: `set-${set}-header`, kind: "header", match: "List-Unsubscribe", priority: draw() % 4 }),
    );

    const view = renderHook(({ rules }) => useRuleDescriptions(rules, [], [], false, words), {
      initialProps: { rules: rows },
    });
    const check = (list: readonly RuleEntity[]) => {
      for (const row of view.result.current.rules) {
        expect(view.result.current.factsOf(row).rank).toEqual(real(row, list));
      }
    };
    check(rows);
    const joined = rule({
      id: `set-${set}-joined`,
      kind: "domain",
      match: pick(names),
      priority: draw() % 4,
      destination: pick(places),
    });
    view.rerender({ rules: [...rows, joined] });
    check([...rows, joined]);
    view.rerender({ rules: rows });
    check(rows);
  }
});
