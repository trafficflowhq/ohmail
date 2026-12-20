import { readSeqAndSession, waitBaseline } from "../wait-baseline.js";
import { describeError, silentLogger } from "@trafficflow/core/mail";
import { DEFAULT_SSE, type ApiDeps } from "../deps.js";
import { errorResponse } from "../responses.js";
import { sseDisabledResponse, streamNotHeldResponse } from "./sse-disabled.js";
import type { Route } from "../router.js";
import { accessFor } from "./shared.js";

/**
 * The reconnect hint after a FAILED read. A clean close makes the browser re-dial on the last
 * `retry:` it was given, and the opening 3 s hint turned a database episode into a new invocation
 * and a baseline read every 3 s per stream; the `/sync` poll the stream replaces backs off to 60 s.
 */
const RETRY_AFTER_FAILURE = "retry: 30000\n\n";

/**
 * LIVE STREAM COUNTERS, per warm instance.
 *
 * Module scope on purpose: this is the only cheap place a serverless host can count its own
 * concurrent streams. It is honestly a PER-INSTANCE bound, not a global one — N warm
 * instances admit N × the cap — so it is a blast-radius limiter, not a quota. The real cost
 * control is `sse.enabled === false` (the beta default); these caps exist so that turning SSE
 * on cannot be turned into an unbounded invocation bill by a single looping client.
 */
interface LiveStream { readonly sessionId: string; readonly name: string | null; readonly end: () => void }
/** Each account's live streams on this instance, oldest first (a Set keeps insertion order). */
const liveByAccount = new Map<string, Set<LiveStream>>();
let liveTotal = 0;

const openStream = (accountId: string, s: LiveStream): void => {
  const set = liveByAccount.get(accountId) ?? new Set<LiveStream>();
  liveByAccount.set(accountId, set);
  set.add(s);
  liveTotal += 1;
};
/** Releases `s` once; any later call for it is a no-op. */
const closeStream = (accountId: string, s: LiveStream): void => {
  const set = liveByAccount.get(accountId);
  if (!set?.delete(s)) return;
  if (set.size === 0) liveByAccount.delete(accountId);
  liveTotal -= 1;
};

/**
 * The stream a dial at the account's cap supersedes: the oldest of the session that would hold the
 * most counting this dial, the dialer's own on a tie. `null` when that is one each: the cap refuses
 * another device, never a client's own re-dial.
 */
function superseded(streams: ReadonlySet<LiveStream>, sessionId: string): LiveStream | null {
  const bySession = new Map<string, LiveStream[]>();
  for (const s of streams) {
    const list = bySession.get(s.sessionId);
    if (list) list.push(s); else bySession.set(s.sessionId, [s]);
  }
  const own = bySession.get(sessionId);
  let pick = own ?? null;
  let most = own ? own.length + 1 : 1;
  for (const [id, list] of bySession) if (id !== sessionId && list.length > most) { pick = list; most = list.length; }
  return most >= 2 && pick ? pick[0]! : null;
}

const endings = () => ({ wait_changed: 0, wait_timeout: 0, wait_session_ended: 0, wait_client_gone: 0 });
const newCounts = () => ({
  overlap: { wait_admissions: 0, wait_overlapping: 0 },
  refused: { wait_account_cap: 0, wait_process_cap: 0 },
  ended: { wait_standard: endings(), wait_long: endings() },
});
let counts = newCounts();
let reportTimer: ReturnType<typeof setTimeout> | undefined;

function reportWaits(log: NonNullable<ApiDeps["logger"]>): void {
  if (reportTimer) return;
  reportTimer = setTimeout(() => {
    reportTimer = undefined;
    log.info("wait_overlap", counts.overlap);
    log.info("wait_refused", counts.refused);
    log.info("wait_ended", counts.ended);
    counts = newCounts();
    if (liveTotal) reportWaits(log);
  }, 60_000);
  reportTimer.unref?.();
}

/** Subscribe before reading. Between reads only a slot and the subscription stay live. */
async function waitForChange(
  req: Request, deps: ApiDeps, after: string, name: string | null, limit: number, web: boolean, renew: boolean,
): Promise<Response> {
  const { accountId, sessionId } = deps.session!;
  const hub = deps.changeWake!;
  const maximum = Math.min(deps.sse?.lifetimeMs ?? DEFAULT_SSE.lifetimeMs, deps.sse?.waitWebMaxMs ?? 24_000);
  const headers: Record<string, string> = {
    "cache-control": "no-store",
    ...(name === null && maximum > 24_000 ? { "x-ohmail-wait-ms": String(maximum) } : {}),
    ...(name === null && deps.sse?.waitShared ? { "x-ohmail-wait-shared": "1" } : {}),
  };
  const empty = () => new Response(null, { status: 204, headers });
  let outcome: keyof ReturnType<typeof endings> = "wait_session_ended";
  let done = false;
  let release!: () => void;
  const signal = new Promise<void>((resolve) => { release = resolve; });
  const end = (): void => { done = true; finish(); release(); };
  const slot = { sessionId, name, end };
  openStream(accountId, slot);
  const until = Date.now() + limit;
  let expired = false;
  let finish!: () => void;
  const deadline = new Promise<void>((resolve) => { finish = resolve; });
  let stopping = false;
  const timeout = () => { expired = true; if (web || stopping) finish(); release(); };
  const stop = () => { stopping = true; timeout(); };
  const timer = setTimeout(timeout, limit);
  req.signal.addEventListener("abort", end, { once: true });
  let unsubscribe: (() => void) | undefined;
  let check: ReturnType<typeof setTimeout> | undefined;
  try {
    if (req.signal.aborted) return empty();
    const since = after === "start" ? null : BigInt(after);
    let advanced = false;
    unsubscribe = hub.subscribe(accountId, (seq) => {
      if (since !== null && seq > since) { advanced = true; release(); }
    });
    const bounded = <T>(read: Promise<T>) => web ? Promise.race([read, deadline]) : read;
    if (hub.ready && !await bounded(hub.ready())) return empty();
    if (done) return empty();
    const early = waitBaseline(req, sessionId);
    let head = early?.current() && early.head ? early.head : await bounded(readSeqAndSession(deps.db, accountId, sessionId));
    if (!head?.live || done) return empty();
    // The normal timeout answer carries the authenticated head already read.
    if (deps.waitShutdown?.aborted) stop();
    else deps.waitShutdown?.addEventListener("abort", stop, { once: true });
    const spread = web && limit > 24_000 ? Math.floor(Math.random() * 3_000) : 0;
    let next = until - limit + 24_000 - spread;
    while (since === head.seq && !expired) {
      if (web && next < until) {
        await Promise.race([signal, new Promise<void>((resolve) => {
          check = setTimeout(resolve, Math.max(0, next - Date.now()));
        })]);
      } else await signal;
      if (done) return empty();
      if (stopping || (expired && !advanced)) break;
      const notified = advanced;
      const read = async () => {
        const current = await readSeqAndSession(deps.db, accountId, sessionId);
        if (!current.live || done) return null;
        const access = await accessFor(deps, accountId);
        return access && !access.ok ? null : current;
      };
      const current = await Promise.race([read(), deadline]);
      if (done || current === null) return empty();
      if (!current) break;
      head = current;
      if (notified) break;
      next += 24_000;
    }
    outcome = since !== null && head.seq !== since ? "wait_changed" : "wait_timeout";
    // The next long wait must not reuse a socket on the draining process.
    if (stopping && web && maximum > 24_000) headers.connection = "close";
    return Response.json({ seq: String(head.seq) }, {
      headers: renew && expired && !stopping ? { ...headers, "x-ohmail-wait-renew": "1" } : headers,
    });
  } finally {
    counts.ended[web ? "wait_long" : "wait_standard"][done || req.signal.aborted ? "wait_client_gone" : outcome]++;
    clearTimeout(timer);
    clearTimeout(check);
    deps.waitShutdown?.removeEventListener("abort", stop);
    req.signal.removeEventListener("abort", end);
    closeStream(accountId, slot);
    unsubscribe?.();
  }
}

/** A dial's own name for its stream (`?stream=`); anything else names nothing. */
const STREAM_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** Test seam: forget the counters (a leaked count would poison later assertions). */
export function resetSseCounters(): void {
  liveByAccount.clear();
  liveTotal = 0;
  clearTimeout(reportTimer);
  reportTimer = undefined;
  counts = newCounts();
}

/** Observability seam for tests and the cap assertions. */
export function sseLiveCounts(): { total: number; byAccount: Record<string, number> } {
  return { total: liveTotal, byAccount: Object.fromEntries([...liveByAccount].map(([a, s]) => [a, s.size])) };
}

/**
 * Bounded SSE (raw): `event: ready` once subscribed, an `event: ping` heartbeat and a content-free
 * `event: sync` wake when the account's max seq advances; the client pulls `GET /sync?since=`.
 * Lossy by design. Ends at a bounded lifetime, or at the first read that finds its session revoked
 * or its account refused by the entitlements port. Push: `deps.changeWake`, one session-mode LISTEN
 * per instance; poll: always, the floor (a dead LISTEN costs latency only). `sse.enabled === false`
 * ⇒ 503 `sse_disabled`; `sse.holds === false` ⇒ 204, no slot, hub or poll; `maxPerAccount` 429,
 * `maxPerInstance` 503; at the account cap a dial supersedes a session's own earlier stream
 * (`superseded`). One serialized, caught poll loop.
 */

/**
 * How many enqueued-but-unread frames a stream may hold before it is closed as unread. Frames
 * here are tiny (a ping, a `{"seq":n}`), so this is about a CONSUMER that has stopped reading,
 * not about volume: 32 frames is minutes of heartbeats or a burst of wakes nobody is draining.
 */
export const SSE_MAX_BUFFERED_FRAMES = 32;
export const eventsRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/events",
    relay: true,
    // `connection`: on a per-invocation-second platform an open stream is a LIVE FUNCTION
    // for its whole lifetime, with a poll loop querying `change_log` behind it, and the client
    // reconnects forever. The `enabled`/`maxPerAccount`/`maxPerInstance` controls below are
    // per-instance blast-radius limits; the class is what keeps an unproven account off it.
    // Being `raw` used to mean this route could not be gated AT ALL — see RAW_PIPELINE.
    cost: "connection",
    options: { raw: true },   // reduced pipeline: no JSON envelope / CSRF / idempotency
    handler: async (req, deps) => {
      const { accountId, sessionId } = deps.session!;   // raw pipeline still runs withSession (401 if none)
      const cfg = { ...DEFAULT_SSE, ...(deps.sse ?? {}) };
      const log = deps.logger ?? silentLogger;
      const enc = new TextEncoder();

      const after = cfg.wait && deps.changeWake ? req.headers.get("x-ohmail-wait") : null;
      if (after !== null && after !== "start" && !/^(0|[1-9][0-9]{0,18})$/.test(after)) {
        return new Response(null, { status: 400 });
      }
      if (cfg.enabled === false && after === null) return sseDisabledResponse();
      if (cfg.holds === false) return streamNotHeldResponse();
      const raw = new URL(req.url).searchParams.get("stream");
      const name = raw !== null && STREAM_NAME.test(raw) ? raw : null;
      // The client left the stream it names, whether or not this host heard it go.
      if (name !== null) {
        for (const s of liveByAccount.get(accountId) ?? []) if (s.sessionId === sessionId && s.name === name) { s.end(); break; }
      }
      const mine = liveByAccount.get(accountId);
      const atCap = cfg.maxPerAccount != null && (mine?.size ?? 0) >= cfg.maxPerAccount;
      const victim = after === null && atCap && mine ? superseded(mine, sessionId) : null;
      const cap = after !== null ? cfg.waitMax ?? cfg.maxPerInstance : cfg.maxPerInstance;
      if (after !== null) reportWaits(deps.waitLogger ?? silentLogger);
      if (victim === null && cap != null && liveTotal >= cap) {
        if (after !== null) counts.refused.wait_process_cap++;
        return errorResponse("sse_capacity", 503, "too many open event streams on this instance; poll GET /sync");
      }
      if (atCap && victim === null) {
        if (after !== null) counts.refused.wait_account_cap++;
        return errorResponse("sse_too_many_streams", 429, "too many open event streams for this account");
      }
      if (after !== null) {
        counts.overlap.wait_admissions++;
        if (mine && [...mine].some((s) => s.sessionId === sessionId)) counts.overlap.wait_overlapping++;
        const requested = raw === null ? req.headers.get("x-ohmail-wait-ms") : null;
        const web = requested !== null && /^-?\d+$/.test(requested);
        const expiry = deps.session!.accessExpiresAt;
        const remaining = web && expiry ? Math.max(0, expiry.getTime() - deps.now().getTime()) : Infinity;
        const limit = web ? Math.min(Math.max(1_000, Number(requested)), cfg.waitWebMaxMs ?? 24_000)
          : name === "native-phone" ? 180_000 : name === "cloud-door" ? 120_000 : 24_000;
        const duration = Math.min(cfg.lifetimeMs, limit, remaining);
        return waitForChange(req, deps, after, name, duration, web, duration === remaining);
      }
      if (victim !== null) {
        // No identifiers; many `own: true` lines would say the host's abort is not arriving.
        log.info("sse_stream_superseded", { own: victim.sessionId === sessionId });
        victim.end();
      }

      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let lifetime: ReturnType<typeof setTimeout> | undefined;
      let wake: (() => void) | undefined;          // resolves the poll loop's sleep early
      let self: LiveStream | null = null;
      const now = (): number => (cfg.now ? cfg.now() : Date.now());
      /** When the consumer last took every queued frame (the source's `pull`). */
      let deliveredAt = now();
      /** The hub unsubscribe, once subscribed. Idempotent by the hub's contract. */
      let unhook: (() => void) | null = null;
      let unlisten: (() => void) | null = null;

      const stop = (): void => {
        if (heartbeat) clearInterval(heartbeat);
        if (lifetime) clearTimeout(lifetime);
        heartbeat = undefined;
        lifetime = undefined;
        unhook?.();                                 // stop receiving pushed wakes at once
        unhook = null;
        unlisten?.();
        unlisten = null;
        wake?.();                                   // let the loop observe `closed` at once
        if (self !== null) closeStream(accountId, self);
      };

      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const send = (s: string): void => {
            if (closed) return;
            // A consumer that has stopped reading must be DROPPED, not buffered for: `enqueue`
            // never blocks, so without this bound a pushed stream to a stalled client is
            // unbounded memory held by this instance. `desiredSize` goes negative by exactly
            // the number of unread frames past the high-water mark.
            if (controller.desiredSize !== null && controller.desiredSize <= -SSE_MAX_BUFFERED_FRAMES) {
              finish();
              return;
            }
            try { controller.enqueue(enc.encode(s)); } catch { finish(); /* a gone subscriber */ }
          };
          const finish = (): void => {
            closed = true;
            stop();
            try { controller.close(); } catch { /* already closed */ }
          };
          // A failed read: one line with the error's class and nothing else, the 30 s hint, the close.
          const readFailed = (err: unknown): void => {
            log.warn("sse_read_failed", { errorClass: describeError(err).errorClass });
            send(RETRY_AFTER_FAILURE);
            send("event: sync_failed\ndata: {}\n\n");
            finish();
          };
          // A re-dial that names or supersedes this stream ends it; its client waits 30 s to dial again.
          self = { sessionId, name, end: () => { send(RETRY_AFTER_FAILURE); finish(); } };
          openStream(accountId, self);
          // From the open, not the first read: the server, never the platform, ends the stream.
          lifetime = setTimeout(finish, cfg.lifetimeMs);

          // The client left (the host aborts its request): its slot goes now, not at the lifetime.
          if (req.signal.aborted) { finish(); return; }
          req.signal.addEventListener("abort", finish, { once: true });
          unlisten = () => req.signal.removeEventListener("abort", finish);

          send("retry: 3000\n\n");                       // EventSource reconnect hint
          let lastSeq: bigint;
          // When the last read that found the session live and its account admitted was ISSUED: a
          // pushed frame rides it.
          let liveReadAt = 0;
          /** The door's own access question, asked as `withSpendGate` asks it for this class (no
           *  options). `null` admits, as at the door; a throw is no answer and fails open, as the
           *  port does, with one line carrying the error's class. */
          const accessHolds = async (): Promise<boolean> => {
            try {
              const verdict = await accessFor(deps, accountId);
              return !(verdict && !verdict.ok);
            } catch (err) {
              log.warn("sse_access_unreadable", { errorClass: describeError(err).errorClass });
              return true;
            }
          };
          // A refused account: the 30 s hint, then ONE ordinary wake so the client asks `/sync` now
          // (where that read shares this process's verdict, it meets the 402 first); then the close.
          const accessRefused = (): void => {
            send(RETRY_AFTER_FAILURE);
            send(`event: sync\ndata: {"seq":${lastSeq}}\n\n`);
            finish();
          };
          try {
            const issuedAt = now();
            const first = await readSeqAndSession(deps.db, accountId, sessionId);
            if (!first.live) { finish(); return; }
            lastSeq = first.seq;                          // don't replay backlog: start at current max
            if (!(await accessHolds())) { accessRefused(); return; }
            liveReadAt = issuedAt;
          } catch (err) {
            readFailed(err);
            return;
          }
          if (closed) return;                              // ended while its first read was out

          /**
           * THE PUSHED WAKE. Subscribed AFTER the first read on purpose: a commit landing in
           * the gap between the read and the subscription is missed here and caught by the poll
           * — the benign direction. The other order would deliver a wake into an uninitialized
           * `lastSeq`. Wrapped in a catch even though the hub's contract says it never throws,
           * because the hub is a HINT and a hint must not be able to kill the stream it hints at.
           * The seq comes from the NOTIFY payload, so a pushed frame costs zero DB reads. Its
           * session is the reads' to recheck: a frame goes out only within two poll intervals of
           * the last read that found it live, so a read queued behind a busy pool holds frames back.
           */
          try {
            unhook = deps.changeWake?.subscribe(accountId, (seq) => {
              if (closed) return;
              if (now() - liveReadAt > 2 * cfg.pollMs) return;   // stale: the next read decides
              if (seq > lastSeq) {
                lastSeq = seq;
                send(`event: sync\ndata: {"seq":${seq}}\n\n`);
              }
            }) ?? null;
          } catch {
            unhook = null;                       // push is unavailable; the poll carries the stream
          }

          // NAMED frames, not comments: `EventSource` surfaces only events, and a client that has
          // heard nothing since `open` cannot tell a live stream from one a proxy is holding. A
          // client with no listener for a name ignores it.
          send("event: ready\ndata: {}\n\n");
          // THE SLOT GOES WITH THE DELIVERY: a live consumer takes every ping as it is sent, so
          // nothing taken for two heartbeats (the client's own silence bound) is a consumer that has
          // stopped, and its cap slot is freed now rather than at the lifetime. A runtime that keeps
          // reading into a dead socket is not seen here; the lifetime bounds that one.
          heartbeat = setInterval(() => {
            if (now() - deliveredAt >= 2 * cfg.heartbeatMs) { finish(); return; }
            send("event: ping\ndata: {}\n\n");
          }, cfg.heartbeatMs);

          // The serialized poll loop. Deliberately not awaited by `start` (the Response has to
          // be returned immediately), but each iteration awaits the previous one, so at most
          // one query per stream is ever in flight.
          void (async () => {
            while (!closed) {
              await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, cfg.pollMs);
                // Early wake clears the timer, so a closed stream does not hold the event loop
                // open for a whole poll interval.
                wake = () => { clearTimeout(timer); resolve(); };
              });
              if (closed) return;
              try {
                const issuedAt = now();
                const t = await readSeqAndSession(deps.db, accountId, sessionId);
                if (!t.live) { finish(); return; }        // the session ended: so does its stream
                if (!(await accessHolds())) { accessRefused(); return; }   // so does a refused account's
                liveReadAt = issuedAt;
                if (t.seq > lastSeq) { lastSeq = t.seq; send(`event: sync\ndata: {"seq":${t.seq}}\n\n`); }
              } catch (err) {
                readFailed(err);
                return;
              }
            }
          })();
        },
        pull() { deliveredAt = now(); },
        cancel() { closed = true; stop(); },
      });

      // `no-transform` keeps a compressing hop (Next's own `compression()` honours it) from
      // holding frames; `X-Accel-Buffering` asks the same of a buffering proxy.
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          "X-Accel-Buffering": "no",
          "Connection": "keep-alive",
        },
      });
    },
  },
];
