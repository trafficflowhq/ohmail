import { createLogger } from "@trafficflow/core/mail";
import { describe, it, expect, afterEach, vi } from "vitest";
import { createApp, apiRoutes, type ApiDeps, type SseConfig } from "@trafficflow/api";
import { users } from "@trafficflow/db";
import { resetSseCounters, sseLiveCounts } from "../src/routes/events.js";
import { SSE_DISABLED_REFUSAL } from "@trafficflow/db/cloud";
import { makeDeps, seedSession, seedSessionFor, req, FIXED_NOW } from "./helpers.js";

/**
 * `GET /events` as a COST surface (risk 9), not just a protocol.
 *
 * Every open stream is a serverless function running for its whole lifetime and reconnecting
 * forever. Authentication does not bound that at all: each request is perfectly legitimate, so a
 * client in a loop is denial-of-WALLET. Three properties, none of which existed:
 *   1. the server decides whether SSE runs at all (a client-bundle flag is not a control),
 *   2. concurrency is capped per account and per instance,
 *   3. the poll is ONE serialized, caught loop — not overlapping `setInterval` callbacks.
 */
const app = createApp(apiRoutes);
const H = (r: Request, d: ApiDeps, sse?: SseConfig): Promise<Response> =>
  app.handle(r, { ...d, session: null, idempotency: null, ...(sse ? { sse } : {}) });

const TINY: SseConfig = { heartbeatMs: 15, pollMs: 10, lifetimeMs: 150 };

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

afterEach(() => { resetSseCounters(); });

describe("SSE is off unless the SERVER enables it", () => {
  it("enabled:false → 503 sse_disabled, and no stream is opened", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    const res = await H(req("GET", "/events", { bearer: s.token }), deps, { ...TINY, enabled: false });
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("sse_disabled");
    // 503 (not 404) matters: `EventSource` treats a non-200 as terminal and stops reconnecting,
    // so a client shipped with its own flag on backs off instead of hammering the endpoint.
    expect(sseLiveCounts().total).toBe(0);
  });

  it("the refusal the 5xx signal leaves out is the one this route answers while it is off", async () => {
    // `SSE_DISABLED_REFUSAL` is matched against the request log by method, path and status; this
    // drives the route itself, so a moved route or a changed status cannot leave the signal blind.
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    const res = await H(req(SSE_DISABLED_REFUSAL.method, SSE_DISABLED_REFUSAL.path, { bearer: s.token }), deps, { ...TINY, enabled: false });
    expect(res.status).toBe(SSE_DISABLED_REFUSAL.status);
    expect((await res.json()).error.code).toBe(SSE_DISABLED_REFUSAL.code);
  });

  it("the gate is checked BEFORE the session's account is used, so it cannot be worked around per account", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    for (let i = 0; i < 3; i++) {
      const res = await H(req("GET", "/events", { bearer: s.token }), deps, { ...TINY, enabled: false });
      expect(res.status).toBe(503);
    }
    expect(sseLiveCounts().total).toBe(0);
  });
});

describe("SSE concurrency caps", () => {
  it("the (N+1)th device's stream for one ACCOUNT is 429, and the count is released when streams close", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    const [s2, s3] = await Promise.all([0, 1].map(() => seedSessionFor(db, { accountId: s.accountId, userId: s.userId, now: FIXED_NOW })));
    const cfg: SseConfig = { heartbeatMs: 50, pollMs: 50, lifetimeMs: 400, maxPerAccount: 2 };

    const a = await H(req("GET", "/events", { bearer: s.token }), deps, cfg);
    const b = await H(req("GET", "/events", { bearer: s2!.token }), deps, cfg);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(sseLiveCounts().total).toBe(2);

    const third = await H(req("GET", "/events", { bearer: s3!.token }), deps, cfg);
    expect(third.status).toBe(429);
    expect((await third.json()).error.code).toBe("sse_too_many_streams");

    // Draining both lets their lifetime close them; the counter must return to zero or the cap
    // would slowly strangle a legitimate user on a long-lived warm instance.
    await Promise.all([drain(a), drain(b)]);
    expect(sseLiveCounts().total).toBe(0);
    expect(sseLiveCounts().byAccount).toEqual({});
  }, 20_000);

  it("the per-INSTANCE cap answers 503 (capacity), which is a different signal from the per-account 429", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    const cfg: SseConfig = { heartbeatMs: 50, pollMs: 50, lifetimeMs: 300, maxPerAccount: 5, maxPerInstance: 1 };

    const a = await H(req("GET", "/events", { bearer: s.token }), deps, cfg);
    expect(a.status).toBe(200);
    const b = await H(req("GET", "/events", { bearer: s.token }), deps, cfg);
    expect(b.status).toBe(503);
    expect((await b.json()).error.code).toBe("sse_capacity");
    await drain(a);
  }, 20_000);
});

/**
 * A MINIMAL `select` for the poll loop: `/events` only ever runs
 * `select({max, live}).from(change_log).where(...)`, so a stub with that one shape is enough — and
 * it keeps the instrumentation off the session path, which is a different query entirely. A row
 * answers `live: true` as production does for a live session; without it the stream ends.
 *
 * The stub sits on the pool's own handle, the one the binder knows, so the handle the host mints
 * for the request (a view of it, bound to the session's account) asks its poll through it. The
 * session is preset on `deps` instead of being resolved from a token, so nothing but the poll
 * touches this fake.
 */
function pollOn(db: object, onPoll: () => Promise<Array<{ max: string | null; live?: boolean }>>): void {
  Object.defineProperty(db, "select", {
    configurable: true, writable: true,
    value: () => ({
      from: (table: unknown) => ({
        where: () => table === users ? { limit: async () => [{ emailVerifiedAt: FIXED_NOW }] } : onPoll(),
      }),
    }),
  });
}

const PRESET_SESSION: ApiDeps["session"] = {
  accountId: "11111111-1111-1111-1111-111111111111",
  userId: "22222222-2222-2222-2222-222222222222",
  sessionId: "33333333-3333-3333-3333-333333333333",
  lastTwofaAt: null,
  scope: "full",
  via: "bearer",
};

/** `app.handle` with a session already resolved (no token ⇒ `withSession` leaves it alone). */
const HS = (d: ApiDeps, sse: SseConfig): Promise<Response> =>
  app.handle(req("GET", "/events"), { ...d, session: PRESET_SESSION, idempotency: null, sse });

describe("the poll is one serialized, caught loop", () => {
  it("polls NEVER overlap, even when a poll takes longer than pollMs", async () => {
    // `setInterval` fires on schedule regardless of whether the previous poll finished, so a
    // pooler slower than `pollMs` multiplied one account's query rate exactly when the database
    // was already struggling. This measures the invariant directly: never two in flight.
    const { db, deps } = await makeDeps();
    let inFlight = 0;
    let maxInFlight = 0;
    let polls = 0;
    pollOn(db, async () => {
      polls++;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise((r) => setTimeout(r, 45));      // 3× pollMs: `setInterval` would overlap
        return [{ max: null, live: true }];
      } finally {
        inFlight--;
      }
    });

    const res = await HS(deps, { heartbeatMs: 1000, pollMs: 15, lifetimeMs: 400 });
    await drain(res);
    expect(polls).toBeGreaterThan(1);            // it really did poll repeatedly
    expect(maxInFlight).toBe(1);                 // and never twice at once
  }, 20_000);

  it("a FAILING poll closes the stream with sync_failed instead of becoming an unhandled rejection", async () => {
    const { db, deps } = await makeDeps();
    let calls = 0;
    pollOn(db, async () => {
      calls++;
      if (calls > 1) throw new Error("connection terminated unexpectedly");
      return [{ max: null, live: true }];
    });

    const res = await HS(deps, { heartbeatMs: 1000, pollMs: 10, lifetimeMs: 5_000 });
    const text = await drain(res);               // returns EARLY: the failure closed the stream
    expect(text).toContain("event: sync_failed");
    expect(sseLiveCounts().total).toBe(0);       // and released its slot
  }, 20_000);

  it("the server ends a stream within its lifetime of opening, even when its first read is slow", async () => {
    // A first read held by a busy pool must not push the end past the platform's maxDuration.
    const { db, deps } = await makeDeps();
    pollOn(db, () => new Promise((r) => setTimeout(() => r([{ max: null, live: true }]), 400)));
    const t0 = Date.now();
    await drain(await HS(deps, { heartbeatMs: 60_000, pollMs: 60_000, lifetimeMs: 200 }));
    expect(Date.now() - t0).toBeLessThan(400);
    expect(sseLiveCounts().total).toBe(0);
  }, 20_000);

  it("a stream whose FIRST read fails still closes cleanly and releases its slot", async () => {
    const { db, deps } = await makeDeps();
    pollOn(db, async () => { throw new Error("no connection"); });
    const res = await HS(deps, TINY);
    expect(res.status).toBe(200);                // the stream opened before the DB was touched
    expect(await drain(res)).toContain("event: sync_failed");
    expect(sseLiveCounts().total).toBe(0);
  }, 20_000);
});

it("reports aggregate wait costs once per minute without any identity", async () => {
  const { deps, db } = await makeDeps();
  pollOn(db, async () => [{ max: "8", live: true }]);
  const raw: string[] = [];
  const logger = createLogger({ service: "api", level: "info", sink: (line) => { raw.push(line); } });
  vi.useFakeTimers();
  try {
    const stop = new AbortController();
    const read = (waitMax: number, maxPerAccount: number, long = false) => {
      const r = req("GET", "/events", { headers: { "x-ohmail-wait": "8", ...(long ? { "x-ohmail-wait-ms": "55000" } : {}) } });
      return app.handle(new Request(r, { signal: stop.signal }), {
        ...deps, logger, session: PRESET_SESSION, idempotency: null,
        changeWake: { subscribe: () => () => {} },
        sse: { wait: true, waitWebMaxMs: 55_000, lifetimeMs: 60_000, pollMs: 100, heartbeatMs: 100, waitMax, maxPerAccount },
      });
    };
    const waits = [read(3, 2), read(3, 2, true)];
    await vi.advanceTimersByTimeAsync(1);
    expect((await read(3, 2)).status).toBe(429);
    const refused = read(2, 3);
    await vi.advanceTimersByTimeAsync(1);
    stop.abort();
    await Promise.all(waits);
    expect((await refused).status).toBe(503);
    await vi.advanceTimersByTimeAsync(60_000);
    const records = raw.map((line) => JSON.parse(line)).filter((r) => r.event.startsWith("wait_"));
    expect(JSON.stringify(records)).not.toContain("requestId");
    const lines = records.map(({ event, service, level, ts, ...fields }) => [event, fields]);
    expect(lines.map(([event]) => event)).toEqual(["wait_overlap", "wait_refused", "wait_ended"]);
    expect(lines[0]![1]).toEqual({ wait_admissions: 2, wait_overlapping: 1 });
    expect(lines[1]![1]).toEqual({ wait_account_cap: 1, wait_process_cap: 1 });
    const gone = { wait_changed: 0, wait_timeout: 0, wait_session_ended: 0, wait_client_gone: 1 };
    expect(lines[2]![1]).toEqual({ wait_long: gone, wait_standard: gone });
    expect(JSON.stringify(lines)).not.toMatch(/@|\d+\.\d+\.\d+\.\d+|[a-f0-9]{8}-|sessionId|accountId/i);
  } finally { vi.useRealTimers(); }
});
