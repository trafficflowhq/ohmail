import { describe, it, expect, afterEach, vi } from "vitest";
import { createApp, apiRoutes, type ApiDeps, type ChangeWakeHub, type SseConfig } from "@trafficflow/api";
import { users } from "@trafficflow/db";
import { resetSseCounters, sseLiveCounts } from "../src/routes/events.js";
import { makeDeps, req, FIXED_NOW } from "./helpers.js";

/**
 * `GET /events` WITH A WAKE HUB — the push half of the realtime channel.
 *
 * `packages/db` NOTIFYs at the `recordChanges` chokepoint (proven against real Postgres in
 * `packages/db/test/change-notify.pg.test.ts`); the host holds one LISTEN connection per
 * instance and fans out through `deps.changeWake`. What THIS file proves is the route's half
 * of the contract:
 *
 *   1. a pushed wake becomes an `event: sync` frame without waiting out a poll period —
 *      the latency upgrade is real, not the poll arriving early;
 *   2. the wake is ACCOUNT-SCOPED and SEQ-GUARDED: another account's wake and a stale seq
 *      both emit nothing;
 *   3. the subscription is released when the stream closes, both by lifetime and by client
 *      cancel — a leaked callback would pin every closed stream's closure for the instance's
 *      life and keep writing into dead controllers;
 *   4. the hub is a HINT: one that throws on subscribe changes nothing about the stream, and
 *      the poll loop keeps running underneath a healthy hub (reliability floor, not fallback).
 *
 * Every case presets the session (the subject is the stream machinery, not auth) and stubs
 * the db to admit that user and script the poll, as `events-cost.test.ts` does.
 */
const app = createApp(apiRoutes);

const PRESET_SESSION: ApiDeps["session"] = {
  accountId: "11111111-1111-1111-1111-111111111111",
  userId: "22222222-2222-2222-2222-222222222222",
  sessionId: "33333333-3333-3333-3333-333333333333",
  lastTwofaAt: null,
  scope: "full",
  via: "bearer",
};
const ACCT = PRESET_SESSION!.accountId;

/**
 * The poll's one query shape, scripted. A row answers `live: true` as production does for a live
 * session. It sits on the pool's own handle, the one the binder knows, so the handle the host mints
 * for the request (a view of it, bound to the session's account) asks its poll through it.
 */
function pollOn(db: object, onPoll: () => Promise<Array<{ max: string | null; live: boolean }>>): void {
  Object.defineProperty(db, "select", {
    configurable: true, writable: true,
    value: () => ({
      from: (table: unknown) => ({
        where: () => table === users ? { limit: async () => [{ emailVerifiedAt: FIXED_NOW }] } : onPoll(),
      }),
    }),
  });
}

/** A hub the test drives by hand, recording its subscription lifecycle. */
function fakeHub() {
  const subs = new Map<string, Set<(seq: bigint) => void>>();
  let unsubscribed = 0;
  const hub: ChangeWakeHub = {
    subscribe(accountId, onWake) {
      let set = subs.get(accountId);
      if (!set) { set = new Set(); subs.set(accountId, set); }
      set.add(onWake);
      return () => {
        if (set!.delete(onWake)) unsubscribed += 1;
      };
    },
  };
  return {
    hub,
    wake(accountId: string, seq: bigint): void {
      for (const cb of [...(subs.get(accountId) ?? [])]) cb(seq);
    },
    live: (accountId: string) => (subs.get(accountId)?.size ?? 0),
    unsubscribedCount: () => unsubscribed,
  };
}

const HS = (d: ApiDeps, sse: SseConfig, hub: ChangeWakeHub | null): Promise<Response> =>
  app.handle(req("GET", "/events"), {
    ...d, session: PRESET_SESSION, idempotency: null, sse, changeWake: hub,
  });

async function drain(res: Response): Promise<string> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += dec.decode(value, { stream: true });
  }
  return text;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

afterEach(() => { resetSseCounters(); });

describe("a pushed wake becomes a frame without a poll", () => {
  it("emits `event: sync` with the PUSHED seq while the poll period has not elapsed", async () => {
    const { db, deps } = await makeDeps();
    const { hub, wake } = fakeHub();
    let polls = 0;
    pollOn(db, async () => { polls++; return [{ max: "5", live: true }]; });

    // pollMs far beyond the lifetime: any sync frame in this stream is push or nothing.
    const res = await HS(deps, { heartbeatMs: 5_000, pollMs: 60_000, lifetimeMs: 250 }, hub);
    setTimeout(() => wake(ACCT, 7n), 30);
    const text = await drain(res);

    expect(text, "the pushed wake never became a frame").toContain('event: sync\ndata: {"seq":7}');
    expect(polls, "the frame above must be push — the poll never ran past its baseline read").toBe(1);
  });

  it("another ACCOUNT's wake and a STALE seq both emit nothing", async () => {
    const { db, deps } = await makeDeps();
    const { hub, wake } = fakeHub();
    pollOn(db, async () => [{ max: "5", live: true }]);

    const res = await HS(deps, { heartbeatMs: 5_000, pollMs: 60_000, lifetimeMs: 250 }, hub);
    setTimeout(() => {
      wake("99999999-9999-9999-9999-999999999999", 50n);  // scoping: not this stream's account
      wake(ACCT, 5n);                                     // stale: the baseline read already covers it
      wake(ACCT, 4n);                                     // behind the baseline outright
    }, 30);
    const text = await drain(res);

    expect(text, "a wake that says nothing new still produced a frame").not.toContain("event: sync\n");
  });

  it("wakes are monotonic: a burst emits each ADVANCE once, replays never", async () => {
    const { db, deps } = await makeDeps();
    const { hub, wake } = fakeHub();
    pollOn(db, async () => [{ max: "5", live: true }]);

    const res = await HS(deps, { heartbeatMs: 5_000, pollMs: 60_000, lifetimeMs: 300 }, hub);
    setTimeout(() => { wake(ACCT, 7n); wake(ACCT, 7n); wake(ACCT, 6n); wake(ACCT, 9n); }, 30);
    const text = await drain(res);

    const frames = [...text.matchAll(/event: sync\ndata: (\{[^\n]*\})/g)].map((m) => m[1]);
    expect(frames).toEqual(['{"seq":7}', '{"seq":9}']);
  });
});

describe("the subscription is released with the stream", () => {
  it("lifetime close unsubscribes, and the slot count returns to zero with it", async () => {
    const { db, deps } = await makeDeps();
    const f = fakeHub();
    pollOn(db, async () => [{ max: null, live: true }]);

    const res = await HS(deps, { heartbeatMs: 5_000, pollMs: 60_000, lifetimeMs: 150 }, f.hub);
    await sleep(50);
    expect(f.live(ACCT), "the stream never subscribed").toBe(1);
    await drain(res);

    expect(f.live(ACCT), "a closed stream is still subscribed — every wake writes into a dead controller").toBe(0);
    expect(f.unsubscribedCount()).toBe(1);
    expect(sseLiveCounts().total).toBe(0);
  });

  it("client CANCEL unsubscribes too — the door the lifetime never reaches", async () => {
    const { db, deps } = await makeDeps();
    const f = fakeHub();
    pollOn(db, async () => [{ max: null, live: true }]);

    const res = await HS(deps, { heartbeatMs: 5_000, pollMs: 60_000, lifetimeMs: 60_000 }, f.hub);
    const reader = res.body!.getReader();
    await reader.read();                        // the retry hint — the stream is live
    await sleep(30);
    expect(f.live(ACCT)).toBe(1);
    await reader.cancel();
    await sleep(10);

    expect(f.live(ACCT), "an EventSource that navigated away stays subscribed for ever").toBe(0);
    expect(sseLiveCounts().total).toBe(0);
  });

  it("a stream cancelled while its first read is out never holds a wake subscription", async () => {
    const { db, deps } = await makeDeps();
    const f = fakeHub();
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    pollOn(db, async () => { await held; return [{ max: null, live: true }]; });

    const res = await HS(deps, { heartbeatMs: 60_000, pollMs: 60_000, lifetimeMs: 60_000 }, f.hub);
    await res.body!.cancel();
    release();
    await sleep(20);

    expect(f.live(ACCT), "a cancelled stream subscribed after its first read").toBe(0);
    expect(sseLiveCounts().total).toBe(0);
  });
});

describe("the hub is a hint, never a dependency", () => {
  it("a hub that THROWS on subscribe changes nothing: the stream serves and the poll still wakes it", async () => {
    const { db, deps } = await makeDeps();
    const hub: ChangeWakeHub = {
      subscribe: () => { throw new Error("LISTEN is down"); },
    };
    let calls = 0;
    pollOn(db, async () => {
      calls++;
      return [{ max: calls > 1 ? "9" : "5", live: true }];   // the poll observes an advance on its second read
    });

    const res = await HS(deps, { heartbeatMs: 5_000, pollMs: 20, lifetimeMs: 250 }, hub);
    const text = await drain(res);

    expect(text, "a broken hub killed the stream").toContain("retry: 3000");
    expect(text, "the poll no longer carries a stream whose hub is broken")
      .toContain('event: sync\ndata: {"seq":9}');
  });

  it("the poll keeps running UNDER a healthy hub — the floor, not a fallback", async () => {
    const { db, deps } = await makeDeps();
    const f = fakeHub();
    let polls = 0;
    pollOn(db, async () => { polls++; return [{ max: "5", live: true }]; });

    const res = await HS(deps, { heartbeatMs: 5_000, pollMs: 30, lifetimeMs: 250 }, f.hub);
    await drain(res);

    // Baseline read + several poll iterations, with a subscribed hub the whole time. Delete the
    // poll loop in favour of push and this goes red: push is a HINT, and a dead LISTEN must
    // degrade latency to pollMs, never to never.
    expect(polls, "the poll stopped under a healthy hub").toBeGreaterThan(3);
  });
});

describe("one change wait with streaming disabled", () => {
  async function door() {
    const { deps, db } = await makeDeps();
    const feed = fakeHub();
    let live = true;
    let seq = "8";
    pollOn(db, async () => [{ max: seq, live }]);
    const read = (after: string, signal?: AbortSignal) => {
      const request = req("GET", "/events", { headers: { "x-ohmail-wait": after } });
      return app.handle(new Request(request, { signal }), {
        ...deps, session: PRESET_SESSION, idempotency: null,
        sse: { enabled: false, wait: true, lifetimeMs: 1_000, pollMs: 100, heartbeatMs: 100 },
        changeWake: feed.hub,
      });
    };
    return {
      read, feed,
      revoke: () => { live = false; },
      advance: () => { seq = "9"; feed.wake(ACCT, 9n); },
    };
  }

  it("returns the current sequence immediately across a gap between waits", async () => {
    const d = await door();
    const response = await d.read("7");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ seq: "8" });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(sseLiveCounts().total).toBe(0);
  });

  it("ignores old and foreign notices and releases its slot on the first new commit", async () => {
    const d = await door();
    const pending = d.read("8");
    await sleep(20);
    expect(d.feed.live(ACCT)).toBe(1);
    d.feed.wake("other", 10n);
    d.feed.wake(ACCT, 8n);
    await sleep(10);
    expect(d.feed.live(ACCT)).toBe(1);
    d.advance();
    expect(await (await pending).json()).toEqual({ seq: "9" });
    expect(d.feed.live(ACCT)).toBe(0);
    expect(sseLiveCounts().total).toBe(0);
  });

  it("withholds the wake when the session was revoked during the wait", async () => {
    const d = await door();
    const pending = d.read("8");
    await sleep(20);
    expect(d.feed.live(ACCT)).toBe(1);
    d.revoke();
    d.advance();
    expect((await pending).status).toBe(204);
    expect(d.feed.live(ACCT)).toBe(0);
  });

  it("drops the listener and the slot when the app leaves", async () => {
    const d = await door();
    const stop = new AbortController();
    const pending = d.read("8", stop.signal);
    await sleep(20);
    expect(sseLiveCounts().total).toBe(1);
    stop.abort();
    expect((await pending).status).toBe(204);
    expect(d.feed.live(ACCT)).toBe(0);
    expect(sseLiveCounts().total).toBe(0);
  });
});

it("clamps browser holds, leaves named streams alone and recovers a missed notice", async () => {
  const { deps, db } = await makeDeps();
  const feed = fakeHub();
  let max = "8";
  pollOn(db, async () => [{ max, live: true }]);
  vi.useFakeTimers();
  try {
    const read = (ms?: string, suffix = "") => app.handle(req("GET", "/events" + suffix, {
      headers: { "x-ohmail-wait": "8", ...(ms ? { "x-ohmail-wait-ms": ms } : {}) },
    }), {
      ...deps, session: PRESET_SESSION, idempotency: null, changeWake: feed.hub,
      sse: { wait: true, waitWebMaxMs: 55_000, lifetimeMs: 200_000, pollMs: 100, heartbeatMs: 100 },
    });
    for (const [ms, suffix, bound] of [
      ["0", "", 1_000], ["999999", "", 55_000], [undefined, "", 24_000],
      ["1000", "?stream=cloud-door", 120_000], ["1000", "?stream=native-phone", 180_000],
    ] as const) {
      const pending = read(ms, suffix);
      await vi.advanceTimersByTimeAsync(bound - 1);
      expect(feed.live(ACCT)).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(feed.live(ACCT)).toBe(0);
      expect(await (await pending).json()).toEqual({ seq: max });
    }
    const pending = read("55000");
    await vi.advanceTimersByTimeAsync(1);
    max = "9";
    await vi.advanceTimersByTimeAsync(23_999);
    expect(await (await pending).json()).toEqual({ seq: max });
  } finally { vi.useRealTimers(); }
});

it("frees the slot on abort during a slow timed recheck", async () => {
  const { deps, db } = await makeDeps();
  const feed = fakeHub();
  const stop = new AbortController();
  let finish!: () => void;
  let reads = 0;
  pollOn(db, async () => {
    if (++reads === 2) await new Promise<void>((resolve) => { finish = resolve; });
    return [{ max: "8", live: true }];
  });
  vi.useFakeTimers();
  try {
    const pending = app.handle(new Request(req("GET", "/events", {
      headers: { "x-ohmail-wait": "8", "x-ohmail-wait-ms": "100000" },
    }), { signal: stop.signal }), {
      ...deps, session: PRESET_SESSION, idempotency: null, changeWake: feed.hub,
      sse: { wait: true, waitWebMaxMs: 100_000, lifetimeMs: 100_000, pollMs: 100, heartbeatMs: 100 },
    });
    await vi.advanceTimersByTimeAsync(24_001);
    expect(reads).toBe(2);
    stop.abort();
    await vi.advanceTimersByTimeAsync(1);
    expect(sseLiveCounts().total).toBe(0);
    expect((await pending).status).toBe(204);
  } finally { finish?.(); vi.useRealTimers(); }
});

it("spreads first rechecks earlier without extending the missed notice bound", async () => {
  const { deps, db } = await makeDeps();
  const feed = fakeHub();
  let reads = 0;
  pollOn(db, async () => [{ max: String(++reads), live: true }]);
  vi.useFakeTimers();
  const draw = vi.spyOn(Math, "random").mockReturnValue(0.5);
  const stop = new AbortController();
  try {
    const pending = app.handle(new Request(req("GET", "/events", {
      headers: { "x-ohmail-wait": "1", "x-ohmail-wait-ms": "100000" },
    }), { signal: stop.signal }), {
      ...deps, session: PRESET_SESSION, idempotency: null, changeWake: feed.hub,
      sse: { wait: true, waitWebMaxMs: 100_000, lifetimeMs: 100_000, pollMs: 100, heartbeatMs: 100 },
    });
    await vi.advanceTimersByTimeAsync(22_499);
    expect(reads).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toBe(2);
    expect(await (await pending).json()).toEqual({ seq: "2" });
  } finally { stop.abort(); draw.mockRestore(); vi.useRealTimers(); }
});

it.each([false, true])("answers a held JSON wait at shutdown without waiting for grace, extended %s", async (extended) => {
  const { deps, db } = await makeDeps();
  const feed = fakeHub();
  const stop = new AbortController();
  const client = new AbortController();
  pollOn(db, async () => [{ max: "8", live: true }]);
  vi.useFakeTimers();
  try {
    const pending = app.handle(new Request(req("GET", "/events", {
      headers: { "x-ohmail-wait": "8", ...(extended ? { "x-ohmail-wait-ms": "100000" } : {}) },
    }), { signal: client.signal }), {
      ...deps, session: PRESET_SESSION, idempotency: null, changeWake: feed.hub, waitShutdown: stop.signal,
      sse: { wait: true, waitWebMaxMs: 100_000, lifetimeMs: 100_000, pollMs: 100, heartbeatMs: 100 },
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(feed.live(ACCT)).toBe(1);
    stop.abort();
    await vi.advanceTimersByTimeAsync(1);
    expect(feed.live(ACCT)).toBe(0);
    expect(sseLiveCounts().total).toBe(0);
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ seq: "8" });
  } finally { client.abort(); vi.useRealTimers(); }
});

it("returns the current browser wait capabilities with an answer and omits disabled options", async () => {
  const { deps, db } = await makeDeps();
  const feed = fakeHub();
  pollOn(db, async () => [{ max: "8", live: true }]);
  for (const enabled of [true, false]) {
    const response = await app.handle(req("GET", "/events", { headers: { "x-ohmail-wait": "start" } }), {
      ...deps, session: PRESET_SESSION, idempotency: null, changeWake: feed.hub,
      sse: { wait: true, waitShared: enabled, waitWebMaxMs: enabled ? 100_000 : undefined, lifetimeMs: 55_000, pollMs: 100, heartbeatMs: 100 },
    });
    expect(response.headers.get("x-ohmail-wait-ms")).toBe(enabled ? "55000" : null);
    expect(response.headers.get("x-ohmail-wait-shared")).toBe(enabled ? "1" : null);
  }
});

it.each([false, true])("closes the upstream for a long wait at shutdown, already stopping %s", async (stopping) => {
  const { deps, db } = await makeDeps();
  const feed = fakeHub();
  const stop = new AbortController();
  pollOn(db, async () => [{ max: "8", live: true }]);
  vi.useFakeTimers();
  try {
    if (stopping) stop.abort();
    const pending = app.handle(req("GET", "/events", {
      headers: { "x-ohmail-wait": "8", "x-ohmail-wait-ms": "100000" },
    }), {
      ...deps, session: PRESET_SESSION, idempotency: null, changeWake: feed.hub, waitShutdown: stop.signal,
      sse: { wait: true, waitWebMaxMs: 100_000, lifetimeMs: 100_000, pollMs: 100, heartbeatMs: 100 },
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(feed.live(ACCT)).toBe(stopping ? 0 : 1);
    stop.abort();
    await vi.advanceTimersByTimeAsync(1);
    expect(feed.live(ACCT)).toBe(0);
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ seq: "8" });
    expect(response.headers.get("connection")).toBe("close");
  } finally { stop.abort(); vi.useRealTimers(); }
});
