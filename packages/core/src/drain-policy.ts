/**
 * The drain policy — the decisions a resuming mirror makes about its own staleness, in one module
 * for every surface with a mirror. Two drain implementations exist: `packages/client-engine` and
 * the sidecar's `cloud-mirror.ts`, and the policy forked twice in one week — a stale-resume
 * threshold and a page limit, each written out in both; a disagreeing threshold means one device
 * calls current what another labels catching-up. Everything here is pure — no store, no clock, no
 * network. In core because the sidecar must not link the engine's barrel. Deliberately not here:
 * the APPLY (two sound implementations over two substrates) and the cold-mirror gate ({@link
 * mirrorStale} is the stamp comparison alone).
 */

/**
 * The freshness contract's three states — what a surface may say about the age of the mirror it
 * renders. Exactly three, never conflated: `unknown` — no drain has EVER completed; a zero-row
 * list is not "empty", it is unanswered, and the surface owes a skeleton, never content and never
 * an empty state. `stale` — a drain has completed, longer ago than {@link STALE_RESUME_MS}; the
 * mirror is renderable truth and MUST be rendered (frame one is local, always), labeled quietly
 * ("as of 14:32 · catching up") until a drain settles — staleness labeled is honest, staleness
 * silent is the bug this type makes unrepresentable. `current` — the last completed drain is
 * recent; plain content, no label.
 */
export type FreshnessState = "unknown" | "stale" | "current";

/** What a surface renders about its mirror's age — see {@link mirrorFreshness}. */
export interface MirrorFreshness {
  state: FreshnessState;
  /** The ISO stamp the state was derived from; `null` whenever the state is `unknown`. */
  asOf: string | null;
}

/**
 * When a resuming mirror stops being "current" and starts being "stale" — the age beyond which
 * the next drain fetches the newest page before replaying its backlog, and a surface labels what
 * it shows. Five minutes, sized from both directions: below it, a visible tab settles a drain
 * every eight seconds, so a healthy surface never pays the freshness path (pinned by
 * `stale-resume-freshness.test.ts`); above it, the surface was not draining at all and the price
 * of guessing wrong is asymmetric — a false positive is one extra snapshot page (~0.5 s), a false
 * negative is the newest mail arriving at the END of an oldest-first replay measured in minutes.
 * One number for every surface: two copies of a threshold is two opinions waiting to diverge.
 */
export const STALE_RESUME_MS = 5 * 60_000;

/**
 * The stale drain asks for dense pages — the backlog diet's client half. A backlog's dominant
 * cost is PAGE COUNT, not page size: each `/sync` page is a serverless invocation with ~10 fixed
 * sequential round trips — measured p50 1,084 ms per 500-row page, of which ~0.4 s no row could
 * ever pay for — so a 1,500-row backlog was four invocations (~5.1 s) where one dense page
 * carries it whole. 2,000 is the server's own MAX_LIMIT; asking more would be clamped anyway.
 * Used ONLY on a backlog catch-up — the same condition that fires the freshen, so the ask and the
 * label are one verdict observed twice. Payload stays modest: a stale span is served coalesced,
 * so the dense page is ~1–2 MB against the platform's 4.5 MB cap.
 */
export const BACKLOG_PAGE_LIMIT = 2000;

/** The mail sync response advertises the peer's wider limit for background body reads. */
export const BODY_PRELOAD_IDS_MAX = 40;
export const BODY_PRELOAD_LIMIT_HEADER = "x-ohmail-body-preload-limit";

/**
 * Is the mirror behind its own threshold — the stamp comparison, alone. `lastDrainAt` is the last
 * COMPLETED drain's instant, written on the driver's OWN clock (never `serverTime`); the engine
 * keeps it in mirror meta, the sidecar in its cursor file, and both spellings of absent are
 * accepted. Absent is STALE here and `unknown` in {@link mirrorFreshness}, and that is why both
 * functions exist: for the RESUME a stampless mirror must read stale — the cost of wrong is one
 * snapshot page versus a whole oldest-first replay; for the LABEL it must read unknown — there is
 * no time to put in "as of …". An unparseable stamp, or one in the FUTURE (the clock stepped back
 * since), reads stale: one freshen, then the drain re-stamps it. The caller supplies the cold gate.
 */
export function mirrorStale(
  lastDrainAt: string | null | undefined,
  now: Date,
  staleMs: number = STALE_RESUME_MS,
): boolean {
  if (lastDrainAt === undefined || lastDrainAt === null) return true;
  const t = Date.parse(lastDrainAt);
  return Number.isNaN(t) || t > now.getTime() || now.getTime() - t > staleMs;
}

/**
 * What a surface may say about this mirror's age — the one derivation of the freshness contract's
 * three states from the drain's own completion stamp on the driver's own clock. Every surface
 * reads THIS: the webapp and phone through `OhmailEngine.freshness()`, the desktop window through
 * the sidecar's `GET /mirror/freshness`. Three renderers, one derivation, so "the label is
 * showing" and "the resume freshens newest-first" are a single fact observed twice rather than
 * two opinions that can drift. The threshold comparison is {@link mirrorStale}'s, minus its
 * absent-is-stale arm — see that function for why the two answers about a missing stamp
 * deliberately differ.
 */
export function mirrorFreshness(
  lastDrainAt: string | null | undefined,
  now: Date,
  staleMs: number = STALE_RESUME_MS,
): MirrorFreshness {
  if (lastDrainAt === undefined || lastDrainAt === null) return { state: "unknown", asOf: null };
  const t = Date.parse(lastDrainAt);
  // An unparseable stamp is the driver's own corrupted write: report unknown rather than a label
  // with no time in it. The next completed drain re-stamps it, and {@link mirrorStale} has
  // already made sure that drain freshens first.
  if (Number.isNaN(t)) return { state: "unknown", asOf: null };
  // A future stamp is stale here as in `mirrorStale`: one verdict, read the same way twice.
  return { state: t > now.getTime() || now.getTime() - t > staleMs ? "stale" : "current", asOf: lastDrainAt };
}

/**
 * How many rows the next `/sync` page may carry — {@link BACKLOG_PAGE_LIMIT} on a backlog
 * catch-up, the driver's own default otherwise. One line, here rather than inline at two call
 * sites, because the ask and the freshen must fire on ONE verdict: a freshen without the dense
 * drain leaves the convergence tail, a dense drain without the freshen labels nothing.
 * `defaultLimit` may be `undefined` — the engine's steady-state ask sends no `limit=` at all; the
 * sidecar passes its configured page size, and neither shape is normalised into the other.
 * Generic in the fallback rather than `number | undefined` so a caller passing a number gets a
 * `number` back: the sidecar stringifies this straight into a query parameter.
 */
export function drainPageLimit<T extends number | undefined>(
  staleResume: boolean,
  defaultLimit: T,
): number | T {
  return staleResume ? BACKLOG_PAGE_LIMIT : defaultLimit;
}

/**
 * HOW LONG A MIRROR WATCHES FOR A BOOKED RESURFACE TO COME BACK. A message put away until a time
 * (`state: "bubbled_up"`, `bubbleUpAt`) is flipped to `resurfaced` by its organizer — on Cloud the
 * worker's pass, which runs about once a minute — so the flip lands up to a minute after the time,
 * plus the cycle it rides in. Three minutes covers that with room, and bounds what a booking whose
 * organizer never flips it (a mailbox nobody organizes) can cost: the watch ends either way.
 */
export const RESURFACE_WATCH_MS = 3 * 60_000;

/**
 * The booked times a mirror holds, as instants: every `bubbled_up` claim's `bubbleUpAt`, in no
 * particular order. Another state, or a time that does not parse, books nothing.
 */
export function bookedResurfaceTimes(
  claims: Iterable<{ state: string; bubbleUpAt?: string | null }>,
): number[] {
  const out: number[] = [];
  for (const c of claims) {
    if (c.state !== "bubbled_up" || typeof c.bubbleUpAt !== "string") continue;
    const t = Date.parse(c.bubbleUpAt);
    if (!Number.isNaN(t)) out.push(t);
  }
  return out;
}

/**
 * THE NEXT POLL, WITH A BOOKED RESURFACE IN VIEW. A mirror with no wake stream spaces its polls out
 * while nothing changes (up to a minute), and that spacing used to decide when a letter booked for
 * nine came back on this device: up to a minute after another device showed it. The booked time is
 * already in the mirror, so the poll is armed for it instead — never later than `steadyMs`, never
 * sooner than it would have been without a booking — and from that time until the flip lands (the
 * booking leaves `booked`) or {@link RESURFACE_WATCH_MS} passes, the poll runs at `watchStepMs`, the
 * cadence a device someone is looking at already polls at. Nothing changes for a mirror with no
 * booking, which is almost every poll: the cost is a few polls around each booked time, not a
 * tighter poll everywhere, and {@link createResurfaceWatch} bounds it across bookings by the hour.
 */
export function resurfaceWatchDelay(
  steadyMs: number,
  booked: readonly number[],
  nowMs: number,
  watchStepMs: number,
): number {
  let delay = steadyMs;
  for (const at of booked) {
    if (!Number.isFinite(at)) continue;
    const until = at - nowMs;
    if (until > 0) delay = Math.min(delay, until);
    else if (-until <= RESURFACE_WATCH_MS) delay = Math.min(delay, watchStepMs);
  }
  return Math.max(0, delay);
}

/**
 * HOW MANY POLLS AN HOUR A BOOKED RESURFACE MAY BRING FORWARD, across every booking a copy holds.
 * One watch is the poll at the booked time plus its short steps until the flip — about two dozen when
 * the organizer is late, a handful when it is not — and watches that overlap share their steps. What
 * no single watch bounds is a run of bookings spread through the hour (twenty letters put away three
 * minutes apart kept the short cadence going for the hour); past this many brought-forward polls in
 * an hour the copy goes back to its own spacing, and a later booking lands on its next ordinary poll.
 */
export const RESURFACE_FAST_POLLS_PER_HOUR = 24;

const HOUR_MS = 60 * 60_000;

/** One copy's booked-resurface poll, with the hourly budget its brought-forward polls draw on. */
export interface ResurfaceWatch {
  /** {@link resurfaceWatchDelay}, while this hour's budget lasts; `steadyMs` once it is spent. */
  delay(steadyMs: number, booked: readonly number[], nowMs: number, watchStepMs: number): number;
}

/**
 * A booked-resurface poll for one mirror's schedule, called once per scheduled poll. A delay shorter
 * than `steadyMs` is a brought-forward poll and spends one of {@link RESURFACE_FAST_POLLS_PER_HOUR}
 * over the last hour; with none left it answers `steadyMs`.
 */
export function createResurfaceWatch(budgetPerHour: number = RESURFACE_FAST_POLLS_PER_HOUR): ResurfaceWatch {
  const spent: number[] = [];
  return {
    delay(steadyMs, booked, nowMs, watchStepMs) {
      const wanted = resurfaceWatchDelay(steadyMs, booked, nowMs, watchStepMs);
      if (wanted >= steadyMs) return steadyMs;
      while (spent.length > 0 && spent[0]! <= nowMs - HOUR_MS) spent.shift();
      if (spent.length >= budgetPerHour) return steadyMs;
      spent.push(nowMs);
      return wanted;
    },
  };
}

/** A change-wait receipt is JSON; the type is matched lowercased so an odd-cased type still counts. */
export function isChangeWaitJson(headers: Headers): boolean {
  return headers.get("content-type")?.toLowerCase().startsWith("application/json") === true;
}

const WEEKDAY = /^(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)$/i;
/** GMT is the standard zone; odd servers write UTC or a numeric offset for the same instants. */
const HTTP_DATE =
  /^[a-z]+, \d{1,2}(?:[ \t]+[a-z]{3}[ \t]+\d{4}|-[a-z]{3}-\d{2})[ \t]+\d{2}:\d{2}:\d{2}[ \t]+(?:GMT|UTC|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/i;
/** A bare asctime carries no zone but means UTC; the day is space-padded when under ten. */
const ASCETIME =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/;

/**
 * Several delays asked for at once in one header line: comma-separated values, each seconds or a
 * whole date, a bare weekday field belonging to the date that follows it. Empty fields are set
 * aside before pairing. The longest wait is returned when every value reads, one complete delay
 * included; `null` leaves the whole line to the reading the caller had. Seconds are the caller's
 * own policy (`secondsMs`), the dates are read here.
 */
export function listedRetryMs(text: string, now: number, secondsMs: (field: string) => number | null): number | null {
  const fields = text
    .split(",")
    .map((field) => field.trim())
    .filter((field) => field !== "");
  let longest: number | null = null;
  for (let at = 0; at < fields.length; at++) {
    let field = fields[at]!;
    if (WEEKDAY.test(field) && at + 1 < fields.length) {
      field = `${field}, ${fields[at + 1]!}`;
      at++;
    }
    const ms = secondsMs(field) ?? httpDateMs(field, now);
    if (ms === null) return null;
    if (longest === null || ms > longest) longest = ms;
  }
  return longest;
}

/** One field as a whole HTTP date, in milliseconds from `now`, or null when the field is no date. */
function httpDateMs(field: string, now: number): number | null {
  if (HTTP_DATE.test(field)) {
    const parsed = Date.parse(field);
    return Number.isFinite(parsed) ? parsed - now : null;
  }
  if (ASCETIME.test(field)) {
    const parsed = Date.parse(`${field} GMT`);
    return Number.isFinite(parsed) ? parsed - now : null;
  }
  return null;
}

/** Keep the first few replies prompt. During a continuous import each
 * renewal can trigger a drain, so group further changes for four seconds.
 * Once a request actually waited, return to normal on that very reply. */
export function createChangeWaitDelay(): (heldMs: number) => number {
  let immediate = 0;
  return (heldMs) => {
    immediate = heldMs >= 1_500 ? 0 : Math.min(4, immediate + 1);
    return immediate === 4 ? 4_000 : 500;
  };
}
