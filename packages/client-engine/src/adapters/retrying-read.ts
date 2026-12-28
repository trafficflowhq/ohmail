import { listedRetryMs } from "@trafficflow/core/drain-policy";
import { OUTBOX_BACKOFF_CAP_MS } from "../engine.js";

/**
 * HOW MANY TIMES ONE READ IS ASKED BEFORE THE CALLER IS TOLD.
 *
 * An ATTEMPT bound, not a wait clamp — the clamp on a server-named wait is
 * {@link OUTBOX_BACKOFF_CAP_MS}, imported so there is exactly one of it in the client. Three
 * because the only answer this retries is a pool that declined work it knows it cannot do yet:
 * two waits of the interval the server named cover a starved pooler, and a third would be a
 * poller holding a promise longer than its own cadence for no better odds.
 */
export const RETRYING_READ_ATTEMPTS = 3;

/**
 * The seconds spellings of `Retry-After` in milliseconds, or null for anything else.
 * Digits-dot-digits before the date parser: `Date.parse` would read "1.5" as a year.
 */
function secondsMs(trimmed: string): number | null {
  const seconds = /^\d+\.\d+$/.test(trimmed) ? Number(trimmed) : null;
  if (seconds !== null) return Math.ceil(Number((seconds * 1000).toFixed(3)));
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  return null;
}

/**
 * WHAT A `Retry-After` HEADER SAYS, IN MILLISECONDS — the one parse in the client.
 *
 * Both spellings RFC 9110 allows: delay-seconds (what the API sends on its `503 db_busy`) and an
 * HTTP-date. An unparseable value is `null`, which every caller reads as "the server named no
 * interval" rather than as zero.
 */
export function retryAfterMsOf(res: Response): number | null {
  return retryAfterIn(res.headers.get("retry-after"));
}

/** {@link retryAfterMsOf} of the header alone, for a shell that asked the server itself and hands its words on. */
export function retryAfterIn(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const seconds = secondsMs(trimmed);
  if (seconds !== null) return seconds;
  const now = Date.now();
  const listed = listedRetryMs(trimmed, now, secondsMs);
  if (listed !== null) return Math.max(0, listed);
  // Bare asctime (no zone) is read as UTC by the shared list parser; here the
  // fallback parses whatever stands alone.
  const when = Date.parse(trimmed);
  if (Number.isNaN(when)) return null;
  return Math.max(0, when - now);
}

const sleep = (ms: number, signal?: AbortSignal | null): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => { clearTimeout(timer); reject(signal?.reason); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** A wait handed in from outside, ended early when the read is cancelled. */
const untilAborted = async (wait: Promise<void>, signal?: AbortSignal | null): Promise<void> => {
  if (!signal) return wait;
  let onAbort = (): void => {};
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  // The cancellation is heard first. The race hears both sides, so a wait that fails after the abort is never an unhandled rejection.
  try {
    await Promise.race([cancelled, wait]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
};

/**
 * THE LONGEST A 429 MAY ASK A READ TO WAIT AND STILL BE WAITED OUT IN PLACE: the server's request
 * window (its listener counts per minute at most). A longer one is a service's hourly rule, which
 * its caller says; a read is never held for it.
 */
export const RATE_LIMIT_WAIT_MAX_MS = 60_000;

/** The wait this answer asks for before the same read, or null when it is handed back as it is. */
function waitAsked(res: Response): number | null {
  if (res.status !== 503 && res.status !== 429) return null;
  const named = retryAfterMsOf(res);
  if (named === null) return null;
  if (res.status === 429) return named <= RATE_LIMIT_WAIT_MAX_MS ? named : null;
  return Math.min(named, OUTBOX_BACKOFF_CAP_MS);
}

/**
 * Wrap a read transport so a 503 naming a `Retry-After` is asked again, and a 429
 * naming one within {@link RATE_LIMIT_WAIT_MAX_MS} (a request budget spent for this
 * window). The decision is status plus header — the API's `db_busy` shape
 * (`middleware.ts#dbBusyResponse`) and its listener's `rate_limited`; an answer
 * naming no interval is handed back.
 * The body is never read — that would consume the stream of the response a
 * give-up must return intact. The wait is `min(header, cap)`. Only GET
 * passes: an automatic second attempt is safe only for reads, so anything
 * else throws before the transport (an absent method is a GET, fetch's own
 * default). Giving up returns the last answer — callers already read that 503.
 */
export function retryingRead<I>(
  inner: (url: string, init?: I) => Promise<Response>,
  opts: { waitFor?: (ms: number) => Promise<void>; attempts?: number } = {},
): (url: string, init?: I) => Promise<Response> {
  const attempts = opts.attempts ?? RETRYING_READ_ATTEMPTS;
  return async (url, init) => {
    const { method, signal } = (init as { method?: unknown; signal?: AbortSignal | null } | undefined) ?? {};
    if (method !== undefined && String(method).toUpperCase() !== "GET") {
      throw new Error(
        `the retrying read transport takes GET only, and was handed ${String(method).toUpperCase()}`,
      );
    }
    let res = await inner(url, init);
    for (let attempt = 1; attempt < attempts; attempt++) {
      const wait = waitAsked(res);
      if (wait === null) return res;
      if (signal?.aborted) throw signal.reason;
      if (opts.waitFor !== undefined) await untilAborted(opts.waitFor(wait), signal);
      else await sleep(wait, signal);
      if (signal?.aborted) throw signal.reason;
      res = await inner(url, init);
    }
    return res;
  };
}
