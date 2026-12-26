import { describe, expect, it, vi } from "vitest";
import { HttpAdapter, OhmailEngine } from "../src/index.js";
import * as selectors from "../src/selectors.js";

/**
 * THE RULE LIST BEHIND `waitingOnOrganizer` IS READ ONLY WHEN A LISTED ROW NAMES A RULE: an
 * empty answer, a lone move, and rule requests already over must not sort the sender's rules.
 * The sibling fake server's GET /sync and GET /organizer-requests are all this needs.
 */
const NOW = new Date("2026-10-02T09:00:00.000Z");
const KEY = { kind: "sender", match: "shop@cedar.example", subjectContains: null, bodyContains: null };
const OTHER = { kind: "sender", match: "birch@elsewhere.example", subjectContains: null, bodyContains: null };
const RULE = {
  id: "rule-cedar", kind: "sender", match: "shop@cedar.example", destination: "INBOX", priority: 0,
  provenance: "manual", enabled: true, stats: { hits: 0, lastHitAt: null, demotions: 0 },
  createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
};

function world() {
  let seq = 10;
  let server: unknown[] = [];
  const fetchImpl = (async (url: string | URL | Request) => {
    const href = String(url);
    let body: unknown = {};
    if (href.includes("/sync?")) {
      const first = href.includes("since=0");
      const creates = first
        ? [{ type: "rule", op: "create", id: RULE.id, seq, updatedAt: RULE.updatedAt, entity: RULE }]
        : [];
      body = {
        changes: { creates, updates: [], moves: [], deletes: [] },
        cursor: String(seq), hasMore: false, serverTime: NOW.toISOString(),
      };
    } else if (href.endsWith("/organizer-requests")) {
      body = { items: server };
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "https://api.test", fetch: fetchImpl }), now: () => NOW });
  return { engine, serverSays: (rows: unknown[]) => { server = rows; } };
}

const settleTo = (engine: OhmailEngine, count: number) =>
  vi.waitFor(() => { expect(engine.waitingOnOrganizer()).toHaveLength(count); });

/** One synchronous read, with the selectors' `rulesList` counted; the spy never outlives the read. */
function readCountingLists(engine: OhmailEngine) {
  const spy = vi.spyOn(selectors, "rulesList");
  try {
    const view = engine.waitingOnOrganizer();
    return { view, lists: spy.mock.calls.length };
  } finally {
    spy.mockRestore();
  }
}

function row(over: Record<string, unknown>) {
  return {
    id: "req-any", kind: "rule.update", state: "pending", mailboxId: "mb-one", holder: { name: "desk" },
    decidedAt: NOW.toISOString(), resolvedAt: null, refusedReason: null,
    target: { rule: KEY, destination: "INBOX" }, ...over,
  };
}

describe("waiting on the organizer reads the rule list only when a row names a rule", () => {
  it("an empty answer lists nothing and reads no rules", async () => {
    const w = world();
    await w.engine.start();
    w.serverSays([]);
    w.engine.refreshWaitingOnOrganizer();
    await settleTo(w.engine, 0);
    const { view, lists } = readCountingLists(w.engine);
    expect(view).toEqual([]);
    expect(lists, "the empty answer reads no rules").toBe(0);
  });

  it("a lone move lists with no rule id and reads no rules", async () => {
    const w = world();
    await w.engine.start();
    w.serverSays([row({ id: "req-move", kind: "message.move", target: { messageId: "letter-one", folder: "INBOX" } })]);
    w.engine.refreshWaitingOnOrganizer();
    await settleTo(w.engine, 1);
    const { view, lists } = readCountingLists(w.engine);
    expect(view.map((r) => [r.requestId, r.ruleId])).toEqual([["req-move", null]]);
    expect(lists, "a move names no rule").toBe(0);
  });

  it("rule targets already over — applied, expired, superseded — read no rules", async () => {
    const w = world();
    await w.engine.start();
    w.serverSays([
      row({ id: "req-done", state: "applied" }),
      row({ id: "req-gone", state: "expired" }),
      row({ id: "req-owned", state: "refused", refusedReason: "superseded" }),
    ]);
    w.engine.refreshWaitingOnOrganizer();
    await settleTo(w.engine, 0);
    const { view, lists } = readCountingLists(w.engine);
    expect(view).toEqual([]);
    expect(lists, "requests already over name no rule to look up").toBe(0);
  });

  it("two visible rule targets, one refused stale, read the list once", async () => {
    const w = world();
    await w.engine.start();
    w.serverSays([
      row({ id: "req-one" }),
      row({ id: "req-two", state: "refused", refusedReason: "stale" }),
    ]);
    w.engine.refreshWaitingOnOrganizer();
    await settleTo(w.engine, 2);
    const { view, lists } = readCountingLists(w.engine);
    expect(view.map((r) => r.ruleId)).toEqual([RULE.id, RULE.id]);
    expect(lists, "the list resolves once for the whole answer").toBe(1);
  });

  it("sixteen mixed rows answer the same with one more pending rule request added", async () => {
    const w = world();
    await w.engine.start();
    let seed = 17;
    const draw = () => { seed = (seed * 16807) % 2147483647; return seed; };
    const states = ["pending", "sent", "refused", "refused", "applied", "expired"] as const;
    const rows = Array.from({ length: 16 }, (_, i) => {
      const state = states[draw() % states.length];
      const target = draw() % 2 === 0
        ? { rule: KEY, destination: "INBOX" }
        : draw() % 2 === 0
          ? { rule: OTHER, destination: "INBOX" }
          : { messageId: "letter-" + (i + 1), folder: "INBOX" };
      return row({
        id: "req-mix-" + (i + 1),
        kind: "rule.update",
        state,
        refusedReason: state === "refused" ? (draw() % 2 === 0 ? "stale" : "no_such_rule") : null,
        target,
        decidedAt: new Date(NOW.getTime() - (draw() % 5400) * 1000).toISOString(),
      });
    });
    w.serverSays(rows);
    w.engine.refreshWaitingOnOrganizer();
    const visible = rows.filter((r) => r.state !== "applied" && r.state !== "expired" && !(r.state === "refused" && (r as { refusedReason?: string }).refusedReason === "superseded")).length;
    await settleTo(w.engine, visible);
    const first = readCountingLists(w.engine);
    for (const r of first.view) {
      const t = r.target as { rule?: { match: string } };
      expect(r.ruleId, "a row's id follows its own target").toBe(t.rule?.match === KEY.match ? RULE.id : null);
    }
    expect(first.view.some((r) => r.ruleId === RULE.id), "a known rule id shows").toBe(true);
    expect(first.view.some((r) => r.ruleId === null), "a null id shows too").toBe(true);

    w.serverSays([...rows, row({ id: "req-extra", target: { rule: OTHER, destination: "INBOX" } })]);
    w.engine.refreshWaitingOnOrganizer();
    await settleTo(w.engine, visible + 1);
    const second = readCountingLists(w.engine);
    expect(second.view.filter((r) => r.requestId !== "req-extra")).toEqual(first.view);
    expect(second.view.find((r) => r.requestId === "req-extra")?.ruleId).toBeNull();
  });
});