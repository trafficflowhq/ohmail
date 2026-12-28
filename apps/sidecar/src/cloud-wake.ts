import { createChangeWaitDelay, isChangeWaitJson, listedRetryMs } from "@trafficflow/core/drain-policy";
import type { Diagnostic } from "./log.js";

/**
 * The cloud door's wake subscription: ONE `GET /events` stream over `authedFetch`, every `sync` frame
 * answered with `mirror.kick()`. A HINT, NEVER A DEPENDENCY: the mirror's poll is the floor. A 402
 * (the account refused, not the channel) PARKS it with no timer until the mirror is served again
 * ({@link CloudWake.rearm}); any other non-200 but 429 ⇒ OFF for the process's life (a host with
 * streaming off answers 503); a 429 means LATER, redialed on `Retry-After` (floored at
 * {@link WAKE_THROTTLE_RETRY_MS}); a THROW before any success ⇒ up to {@link NEVER_CONNECTED_ATTEMPTS}
 * then OFF; a drop AFTER success ⇒ reconnect on backoff for ever.
 */
export const NEVER_CONNECTED_ATTEMPTS = 3;
/** One door per session: a reconnect or a relaunch names the stream it left, and the server ends it. */
export const WAKE_STREAM_NAME = "cloud-door";
/** Reconnect after a HEALTHY stream ends when the server named no `retry:` — the stream cycling. */
export const WAKE_RECYCLE_DELAY_MS = 1_000;
/** The bounds a server's `retry:` field is honoured within: a hint, not a command. */
export const WAKE_RETRY_MIN_MS = 1_000;
export const WAKE_RETRY_MAX_MS = 60_000;
/** Open this long, or having delivered a frame, a stream was healthy: only that resets backoff. */
export const WAKE_HEALTHY_STREAM_MS = 60_000;
export const WAKE_BACKOFF_BASE_MS = 1_000;
export const WAKE_BACKOFF_MAX_MS = 300_000;
/** The floor under a 429 redial — the server said LATER, and later is at most once a minute. */
export const WAKE_THROTTLE_RETRY_MS = 60_000;
/** The floor under a walled redial: however often the mirror is served, at most one dial a minute. */
export const WAKE_WALLED_REDIAL_MIN_MS = 60_000;

export interface CloudWakeConfig {
  auth: { authedFetch(path: string, init?: RequestInit): Promise<Response> };
  /** The wake sink — `mirror.kick`. Must not throw; a throw is treated as a no-op. */
  onWake: () => void;
  log?: Diagnostic;
  /** Test seams. Production takes the defaults above. */
  recycleDelayMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  throttleRetryMs?: number;
}

export interface CloudWake {
  /** Close the stream and stop reconnecting. Idempotent. */
  stop(): void;
  /**
   * The mirror's pull was SERVED: the account answers again. A wake parked on a 402 dials once,
   * at most once per {@link WAKE_WALLED_REDIAL_MIN_MS}, and that dial meets the door's own
   * admission, so a still-refused account parks again. A no-op on any other state.
   */
  rearm(): void;
  /** Is a stream open right now? While it is, the mirror's poll is only the safety floor. */
  live(): boolean | "waiting";
}

/**
 * Parse an SSE byte stream, invoking `onEvent` per dispatched event name and `onRetry` per valid
 * `retry:` field. Minimal by intent: the protocol's `data:`/`id:` fields are deliberately dropped
 * (our frames are content-free wake signals; a client that read data out of them would be
 * building the dependency this channel must never become).
 */
async function readEvents(
  body: ReadableStream<Uint8Array>,
  onEvent: (name: string) => void,
  onRetry: (ms: number) => void,
  isStopped: () => boolean,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = "";
  /** A CR ended a line; a following LF (maybe in a later chunk) is part of that same end. */
  let skipNextLf = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || isStopped()) return;
      buffer += decoder.decode(value, { stream: true });
      if (skipNextLf && buffer !== "") {
        if (buffer.startsWith("\n")) buffer = buffer.slice(1);
        skipNextLf = false;
      }
      for (;;) {
        const cr = buffer.indexOf("\r");
        const nl = buffer.indexOf("\n");
        if (cr < 0 && nl < 0) break;
        const isCr = cr >= 0 && (nl < 0 || cr < nl);
        const cut = isCr ? cr : nl;
        const line = buffer.slice(0, cut);
        if (isCr && cut === buffer.length - 1) {
          // The LF may still come with the next read; the flag holds until then.
          buffer = "";
          skipNextLf = true;
        } else if (isCr && buffer[cut + 1] === "\n") {
          buffer = buffer.slice(cut + 2);
        } else {
          buffer = buffer.slice(cut + 1);
        }
        if (line === "") {
          // Dispatch. The default event name is "message"; ours is "sync".
          if (eventName === "sync") onEvent(eventName);
          eventName = "";
        } else if (line.startsWith("event:")) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith("retry:")) {
          // The field's value, one leading space dropped; only ASCII digits are a value.
          const value = line.slice(6).replace(/^ /, "");
          if (/^[0-9]+$/.test(value)) onRetry(Number(value));
        }
        // `ready` and `ping` frames, comments and `data:` lines fall through, read and unused.
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* the stream is already gone, which is what cancel wanted */
    }
  }
}

export function startCloudWake(cfg: CloudWakeConfig): CloudWake {
  const recycleDelayMs = cfg.recycleDelayMs ?? WAKE_RECYCLE_DELAY_MS;
  const backoffBaseMs = cfg.backoffBaseMs ?? WAKE_BACKOFF_BASE_MS;
  const backoffMaxMs = cfg.backoffMaxMs ?? WAKE_BACKOFF_MAX_MS;
  const throttleRetryMs = cfg.throttleRetryMs ?? WAKE_THROTTLE_RETRY_MS;

  let stopped = false;
  let everConnected = false;
  let failedDials = 0;
  let backoffMs = backoffBaseMs;
  /** The last `retry:` the server sent, clamped; `null` until one arrives. */
  let retryMs: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Parked on a 402: no timer, and only {@link CloudWake.rearm} dials again. */
  let walled = false;
  /** A 402 episode is open: the wall is said once, and the next 200 is said again. */
  let wallEpisode = false;
  let lastWalledDial = Number.NEGATIVE_INFINITY;
  /** A stream answered 200 and has not ended. */
  let open = false;
  let waiting = false;
  let receipt = "start";
  /**
   * Aborts the held request on `stop()`. Without it a stop would leave the reader parked on a
   * `read()` that resolves only when the server next says something — a quit waiting on a
   * heartbeat is a quit that misses the shell's grace period.
   */
  let aborter: AbortController | null = null;

  const wake = (): void => {
    try {
      cfg.onWake();
    } catch {
      /* a wake sink that throws forfeits this wake; the next frame or the poll covers it */
    }
  };

  const scheduleReconnect = (ms: number): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      void connect();
    }, ms);
    // A pending reconnect must not keep the process alive on its own.
    (timer as { unref?: () => void }).unref?.();
  };

  const honourRetry = (ms: number): void => {
    retryMs = Math.min(Math.max(ms, WAKE_RETRY_MIN_MS), WAKE_RETRY_MAX_MS);
  };

  /**
   * AFTER AN OPEN STREAM ENDS, cleanly or mid-read. A healthy one (open WAKE_HEALTHY_STREAM_MS or
   * a frame delivered) resets the backoff and redials on the server's `retry:`. Any other grows
   * the backoff and waits the longer of the two, so a server that answers 200 and closes at once,
   * or a failed read's `retry: 30000`, is never redialled every second. A bare 200 resets nothing.
   */
  const afterStream = (openedAt: number, frames: number): void => {
    if (frames > 0 || performance.now() - openedAt >= WAKE_HEALTHY_STREAM_MS) {
      backoffMs = backoffBaseMs;
      scheduleReconnect(retryMs ?? recycleDelayMs);
      return;
    }
    const waitMs = Math.max(retryMs ?? 0, backoffMs);
    backoffMs = Math.min(backoffMs * 2, backoffMaxMs);
    scheduleReconnect(waitMs);
  };

  const delay = createChangeWaitDelay();
  const connect = async (): Promise<void> => {
    if (stopped) return;
    let res: Response;
    try {
      aborter = new AbortController();
      const request = aborter;
      const deadline = setTimeout(() => request.abort(), 135_000);
      try {
        const started = Date.now();
        res = await cfg.auth.authedFetch(`/events?stream=${WAKE_STREAM_NAME}`, {
          headers: { accept: "text/event-stream, application/json", "x-ohmail-wait": receipt },
          signal: request.signal,
        });
        if (res.status === 200 && isChangeWaitJson(res.headers)) {
          const seq: unknown = (await res.json())?.seq;
          if (stopped) return;
          if (typeof seq !== "string" || !/^(0|[1-9][0-9]{0,18})$/.test(seq)) throw new Error("Invalid change receipt");
          waiting = true;
          everConnected = true;
          backoffMs = backoffBaseMs;
          if (seq !== receipt) wake();
          receipt = seq;
          scheduleReconnect(delay(Date.now() - started));
          return;
        }
        waiting = false;
      } finally { clearTimeout(deadline); }
    } catch (err) {
      waiting = false;
      if (stopped) return;                       // the abort on stop() lands here; say nothing
      if (everConnected) {
        // A drop on a channel that has worked: a blip. Reconnect on backoff, forever — the
        // stream is how mail becomes prompt, and the poll bounds what a long outage costs.
        backoffMs = Math.min(backoffMs * 2, backoffMaxMs);
        scheduleReconnect(Math.max(retryMs ?? 0, backoffMs));
        return;
      }
      failedDials += 1;
      if (failedDials < NEVER_CONNECTED_ATTEMPTS) {
        scheduleReconnect(backoffBaseMs * failedDials);
        return;
      }
      cfg.log?.("cloud_wake_off", {
        err,
        reason: "the hosted events stream never connected; the mirror stays on its poll — " +
          "mail arrives on the poll cadence instead of the push one, nothing else changes",
      });
      stopped = true;
      return;
    }

    if (!res.ok || !res.body) {
      try {
        await res.body?.cancel();
      } catch {
        /* nothing to release */
      }
      // A 429 is the server saying LATER, not never — and it is exactly what a fresh install
      // hears, measured live: the launch's bootstrap is paging `/sync` flat out, the limiter
      // throttles the `/events` dial that rides in beside it, and "permanent for the process"
      // turned one crowded second into a push channel that stayed dead for the install's whole
      // lifetime. So a throttle redials — at the server's own `Retry-After` when it names one,
      // never faster than {@link WAKE_THROTTLE_RETRY_MS} — which is one dial a minute at most,
      // not the reconnect storm the permanent-off doctrine exists to prevent.
      if (res.status === 429) {
        // `Retry-After` is delay-seconds OR an HTTP-date, and a proxy is free to comma-several of
        // them in one line; the longest named pause wins. Reading a whole line with Number() or
        // Date.parse() yields NaN for the combined forms — which would fall to the floor and
        // redial into the very limiter that asked for more time.
        const now = Date.now();
        const raw = res.headers.get("retry-after") ?? "";
        const listed = listedRetryMs(raw, now, (field) => (/^\d+$/.test(field) ? Number(field) * 1000 : null));
        const asSeconds = Number(raw);
        const asDate = raw ? Date.parse(raw) : Number.NaN;
        const fallbackMs = Number.isFinite(asSeconds) && asSeconds > 0
          ? asSeconds * 1000
          : Number.isFinite(asDate)
            ? asDate - now
            : 0;
        const askedMs = listed ?? fallbackMs;
        // The cap keeps an oversized merged delay from overflowing the 32-bit timer to a dial now.
        const waitMs = Math.min(2_147_483_647, Math.max(throttleRetryMs, askedMs));
        cfg.log?.("cloud_wake_throttled", {
          reason: "the hosted events stream is rate-limited right now; the dial repeats on a " +
            "slow cadence and the mirror stays on its poll until it connects",
        });
        scheduleReconnect(waitMs);
        return;
      }
      // THE ACCOUNT, NOT THE CHANNEL: parked with no timer. The mirror's served pull re-arms it.
      if (res.status === 402) {
        walled = true;
        if (!wallEpisode) {
          wallEpisode = true;
          cfg.log?.("cloud_wake_walled", {
            reason: "the hosted account is refused; the wake waits for the mirror to be served again",
          });
        }
        return;
      }
      // Every OTHER refusal is permanent for the process, zero retries: a host with streaming
      // off (503), an unknown route (404), a 403 (an unverified account buys no invocation) —
      // see the header for why redialing a refusing endpoint is the storm this must never start.
      cfg.log?.("cloud_wake_off", {
        status: res.status,
        reason: "the hosted events stream refused; the mirror stays on its poll — " +
          "mail arrives on the poll cadence instead of the push one, nothing else changes",
      });
      stopped = true;
      return;
    }

    if (!everConnected || wallEpisode) {
      everConnected = true;
      wallEpisode = false;
      // Once, and again after each wall, and worth a line: the fact a deploy verification
      // reads to know the realtime channel is live end-to-end for the desktop's Cloud door.
      cfg.log?.("cloud_wake_connected", {
        reason: "the hosted events stream is live; commits on the account now pull the mirror " +
          "within about a second instead of on the poll cadence",
      });
    }
    const openedAt = performance.now();             // monotonic, as the walled redial floor below
    let frames = 0;
    open = true;
    try {
      await readEvents(res.body, () => { frames += 1; wake(); }, honourRetry, () => stopped);
      // A clean end: the server cycles streams on a fixed lifetime by design. The first pull
      // after reconnecting is NOT forced: the poll bounds the loss, and a forced pull per cycle
      // would be a scheduled cost, which is the poll's job, not the stream's.
      open = false;
      afterStream(openedAt, frames);
    } catch {
      // The stream died mid-read (or the abort on stop, which `scheduleReconnect` refuses).
      open = false;
      afterStream(openedAt, frames);
    }
  };

  void connect();

  return {
    live: () => !stopped && (waiting ? "waiting" : open),
    rearm() {
      if (stopped || !walled) return;
      const now = performance.now();
      if (now - lastWalledDial < WAKE_WALLED_REDIAL_MIN_MS) return;
      walled = false;
      lastWalledDial = now;
      void connect();
    },
    stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      try {
        aborter?.abort();
      } catch {
        /* an abort on a settled request is a no-op */
      }
    },
  };
}
