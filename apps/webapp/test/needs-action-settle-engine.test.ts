/** @vitest-environment jsdom */
import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import { getFixtures, type MessageFixture } from "@ohmail/testing";
import { OhmailEngine, actionView, ohboxView, type EngineAdapter, type SyncChange } from "@ohmail/client-engine";
import { DEMO_NOW, FixturesAdapter } from "@ohmail/testing/adapter";

/**
 * A LIFT SETTLED HERE IS SETTLED FOR THAT OPENING ONLY. The engine takes a letter out of Action at once when
 * this device sends it back (Not action, Move, Off); if another device's Undo opens the lift again, the record
 * that follows carries a new `openedAt`, and this device shows it again without a reload.
 */

const at = (hour: number) => new Date(Date.UTC(2026, 6, 22, hour)).toISOString();

function fixtureOf(id: string): MessageFixture {
  return {
    id,
    folder: "ohbox",
    from: { name: id, address: `${id}@example.com` },
    subject: `Subject ${id}`,
    snippet: `snippet ${id}`,
    time: "Mon",
    unread: true,
  };
}

async function world() {
  const base = getFixtures();
  const inner = new FixturesAdapter({
    fixtures: {
      ...base,
      ohbox: [fixtureOf("news"), fixtureOf("own")],
      reads: [],
      receipts: [],
      triage: { replyLater: [], setAside: [], resurface: [] },
    },
  });
  const lift = { openedAt: at(9) };
  const stamp = (c: SyncChange): SyncChange => {
    if (c.type !== "message" || !c.entity) return c;
    if (c.id !== "news")
      return { ...c, entity: { ...(c.entity as object), folder: "INBOX", date: at(8), sortAt: at(8) } };
    return {
      ...c,
      entity: {
        ...(c.entity as object),
        folder: "ohmail/News",
        date: at(7),
        sortAt: at(7),
        needsAction: {
          reason: "Update the card",
          deadline: null,
          place: "ohmail/News",
          openedAt: lift.openedAt,
        },
      },
    };
  };
  const adapter: EngineAdapter = {
    fetchBody: () => inner.fetchBody(),
    withdrawSend: (key, draftId) => inner.withdrawSend(key, draftId),
    async sync(params) {
      const r = await inner.sync(params);
      return {
        ...r,
        changes: {
          ...r.changes,
          creates: r.changes.creates.map(stamp),
          updates: r.changes.updates.map(stamp),
          moves: r.changes.moves.map(stamp),
        },
      };
    },
    async mutate(m, o) {
      const out = await inner.mutate(m, o);
      return { ...out, changes: out.changes.map(stamp) };
    },
  };
  const engine = new OhmailEngine({ adapter, now: () => DEMO_NOW });
  await engine.start();
  return { engine, lift };
}

/** Action's letters and the Ohbox's, together: a letter settled here goes back to News, out of both. */
const inBox = (engine: OhmailEngine): string[] => {
  const v = ohboxView(engine.read(), engine.openRowHeld());
  const a = actionView(engine.read());
  return [...a.fresh, ...a.earlier, ...v.newForYou, ...v.previouslySeen].map((m: EngineMessage) => m.id).sort();
};

const read = (id: string): EngineMutation =>
  ({ kind: "mark_seen", messageIds: [id], unread: false }) as EngineMutation;

describe("a lift settled on this device", () => {
  it("leaves at once, stays settled while its record is the same opening, and comes back when reopened elsewhere", async () => {
    const { engine, lift } = await world();
    expect(inBox(engine), "the premise").toEqual(["news", "own"]);
    engine.settleNeedsAction("news", true);
    expect(inBox(engine)).toEqual(["own"]);
    // A record of the same opening (here, the read it was given) keeps it settled.
    await engine.mutate(read("news"));
    expect(inBox(engine)).toEqual(["own"]);
    // Another device's Undo: the next record carries a new opening.
    lift.openedAt = at(10);
    await engine.mutate({ kind: "mark_seen", messageIds: ["news"], unread: true } as EngineMutation);
    expect(inBox(engine)).toEqual(["news", "own"]);
  });

  it("an Undo here puts it back", async () => {
    const { engine } = await world();
    engine.settleNeedsAction("news", true);
    engine.settleNeedsAction("news", false);
    expect(inBox(engine)).toEqual(["news", "own"]);
  });

  it("settles many letters in one call (Not action, Off), and one Undo brings them all back", async () => {
    const { engine } = await world();
    expect(actionView(engine.read()).fresh.map((m) => m.id), "the premise").toEqual(["news"]);
    engine.settleNeedsAction(["news", "absent"], true);
    expect(actionView(engine.read()).fresh).toEqual([]);
    engine.settleNeedsAction(["news", "absent"], false);
    expect(actionView(engine.read()).fresh.map((m) => m.id)).toEqual(["news"]);
  });
});

it("forgets temporary settlements on a new opening and ignores absent or ordinary mail", async () => {
  const { engine, lift } = await world();
  const held = (engine as unknown as { settledLifts: Map<string, string> }).settledLifts;
  engine.settleNeedsAction(["absent", "own", "news"], true);
  expect([...held.keys()]).toEqual(["news"]);
  lift.openedAt = at(11);
  await engine.mutate(read("news"));
  expect(inBox(engine)).toEqual(["news", "own"]);
  expect(held.size).toBe(0);
});

it("retries a lost Action reply once, bound to the same account and press", async () => {
  vi.stubEnv("NEXT_PUBLIC_API_BASE", "/api");
  const { bindApiOwner, screeningSettings } = await import("../app/api-client");
  const owner = crypto.randomUUID();
  const marker = vi.spyOn(document, "cookie", "get").mockReturnValue(`tf_owner=${owner}`);
  bindApiOwner(owner);
  const requests: RequestInit[] = [];
  const edit = { kind: "enable", enabled: false } as const;
  const press = () => screeningSettings.changeNeedsAction(edit, owner);
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    requests.push(init);
    if (requests.length === 1) throw new TypeError("disconnected");
    return Response.json({ settledAt: "original" }, { headers: { "X-Ohmail-Account": owner } });
  });
  try {
    await expect(press()).resolves.toMatchObject({ settledAt: "original" });
    await press();
    expect(requests).toHaveLength(3);
    const operations = requests.map(r => new Headers(r.headers).get("Idempotency-Key"));
    expect(operations[0]).toBeTruthy();
    expect(operations[0] === operations[1]).toBe(true);
    expect(operations[1] === operations[2]).toBe(false);
    for (const request of requests) {
      expect(new Headers(request.headers).get("X-Ohmail-Expected-Account") === owner).toBe(true);
      expect(JSON.parse(String(request.body))).toEqual({ needsActionEdit: edit, compact: true });
    }
    for (const failure of ["switched", "offline"]) {
      let calls = 0;
      vi.stubGlobal("fetch", async () => {
        calls++;
        if (failure === "switched") bindApiOwner(null);
        throw new TypeError("disconnected");
      });
      await expect(press()).rejects.toBeDefined();
      expect(calls).toBe(failure === "switched" ? 1 : 2);
      bindApiOwner(owner);
    }
  } finally {
    bindApiOwner(null);
    marker.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
