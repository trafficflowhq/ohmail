import { describe, expect, it, vi } from "vitest";
import type { RuleEntity } from "@ohmail/wire";
import { HttpAdapter, OhmailEngine } from "../src/index.js";
import * as selectors from "../src/selectors.js";

/**
 * `waitingOnOrganizer` looks a rule up by its normalized match. With buckets by that key a miss
 * reads none of the rule list's match fields, so twelve rules behind four requests cost at most
 * one match read per rule — a flat scan would pay for every miss again.
 */
const NOW = new Date("2026-10-02T09:00:00.000Z");
const KEY = { kind: "sender", match: "shop@cedar.example", subjectContains: null, bodyContains: null };
const MISSING = { kind: "sender", match: "owl@nowhere.example", subjectContains: null, bodyContains: null };
const BODY_TWIN = { ...KEY, bodyContains: "receipt" };
const STRANGE = { ...KEY, subjectContains: "quarterly" };

/** Twelve rules, already sorted, whose `match` reads are counted; the first two share one match. */
function fakeRules() {
  let reads = 0;
  const mk = (i: number, match: string, body: string | null): RuleEntity => ({
    id: "rule-" + (i + 1), kind: "sender",
    get match() { reads += 1; return match; },
    bodyContains: body,
    destination: "INBOX", priority: 0, provenance: "manual", enabled: true,
    stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
  });
  const rules: RuleEntity[] = [
    mk(0, "  SHOP@Cedar.Example ", "receipt"),
    mk(1, "shop@cedar.example", null),
    ...Array.from({ length: 10 }, (_, i) => mk(i + 2, "birch" + (i + 2) + "@elsewhere.example", null)),
  ];
  return { rules, reads: () => reads };
}

function world() {
  let server: unknown[] = [];
  const fetchImpl = (async (url: string | URL | Request) => {
    const href = String(url);
    const body = href.endsWith("/organizer-requests") ? { items: server }
      : { changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "10", hasMore: false, serverTime: NOW.toISOString() };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "https://api.test", fetch: fetchImpl }), now: () => NOW });
  return { engine, serverSays: (rows: unknown[]) => { server = rows; } };
}

const row = (id: string, target: Record<string, unknown>) => ({
  id, kind: "rule.update", state: "pending", mailboxId: "mb-one", holder: { name: "desk" },
  decidedAt: NOW.toISOString(), resolvedAt: null, refusedReason: null, target,
});

const settleTo = (engine: OhmailEngine, count: number) =>
  vi.waitFor(() => { expect(engine.waitingOnOrganizer()).toHaveLength(count); });

describe("the waiting list buckets rules by normalized match", () => {
  it("a miss and two hits read at most one match per rule", async () => {
    const w = world();
    await w.engine.start();
    const fake = fakeRules();
    w.serverSays([
      row("req-miss", { rule: MISSING, destination: "INBOX" }),
      row("req-key", { rule: KEY, destination: "INBOX" }),
      row("req-body", { rule: BODY_TWIN, destination: "INBOX" }),
      row("req-subject", { rule: STRANGE, destination: "INBOX" }),
    ]);
    w.engine.refreshWaitingOnOrganizer();
    await settleTo(w.engine, 4);
    const spy = vi.spyOn(selectors, "rulesList");
    try {
      spy.mockImplementation(() => fake.rules);
      const view = w.engine.waitingOnOrganizer();
      expect(view.map((r) => [r.requestId, r.ruleId])).toEqual([
        ["req-miss", null], ["req-key", fake.rules[1].id], ["req-body", fake.rules[0].id], ["req-subject", null],
      ]);
      expect(fake.reads(), "a bucketed answer reads each rule's match at most once").toBeLessThanOrEqual(12);
    } finally {
      spy.mockRestore();
    }
  });
});