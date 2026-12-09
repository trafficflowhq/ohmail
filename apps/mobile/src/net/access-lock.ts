/**
 * THE ACCOUNT WALL'S ONE SINK — every authenticated request rides the paired session's transport,
 * and any hosted door may answer `402 subscription_required`. Meeting it where it lands would be
 * one failed read at a time, each screen saying its own thing; the shell subscribes here instead.
 *
 * THE KEY IS THE CODE, never the `reason`, which is display text the API may reword — one place
 * compared it (`state/live.ts`) and never matched the gate. The `Response` is handed back
 * untouched. A STANDALONE phone has no plane: the wrap sits beside the paired door's manager
 * alone (`net/pairing.ts`) and can never raise one.
 */

import { recordVerdict, storedVerdict, verdictsReady, verdictsSettled } from "../state/access-verdict";

/** What the entitlements gate answers, and the one code that means this ACCOUNT, not this request. */
export const ACCESS_REFUSED_STATUS = 402;
export const ACCESS_REFUSED_CODE = "subscription_required";

/**
 * WHERE THIS ACCOUNT STANDS WITH THE SERVICE — the entitlements program's own statement, never a
 * clock this phone runs. Every field is a fact the server holds: a sentence worked out from the
 * device's clock would read differently on a phone whose clock is off, and a sentence about
 * somebody's account is the last place that may happen.
 *
 * A MIRROR of `apps/webapp/app/api-client.ts`'s type of the same name, not an import — this app
 * shares no module with the browser client. `test/account-wall.test.ts` holds the two lists
 * against that file so they cannot drift apart in silence.
 */
export interface AccountLifecycle {
  state: "trialing" | "grace" | "past_due" | "active" | "closed" | "erased";
  /** Why it closed, or `null` — including for a closure the server could not attribute. */
  closedReason: null | "trial_ended" | "canceled" | "unpaid" | "suspended";
  /** While `grace` or `past_due`: when access stops. */
  graceUntil?: string | null;
  /** While `trialing`: when the trial ends. */
  trialEndsAt?: string | null;
  closedAt?: string | null;
  /** When the kept settings are erased; `null` while an operator holds the account. */
  erasureAt?: string | null;
  erasedAt?: string | null;
  formerlyPaid?: boolean;
}

/** The states this build knows. An unknown one drops the whole block — see {@link lifecycleOf}. */
export const LIFECYCLE_STATES = [
  "trialing", "grace", "past_due", "active", "closed", "erased",
] as const;

/** The closure reasons this build has a sentence for. Anything else reads as "not attributed". */
export const CLOSED_REASONS = ["trial_ended", "canceled", "unpaid", "suspended"] as const;

const isoOrNull = (v: unknown): string | null =>
  (typeof v === "string" && v.length > 0 ? v : null);

/**
 * Which refusal this is. WIRE WORDS, not sentences — the copy census reads a `reason:` property
 * as something a person will see, and these two are the service's own vocabulary, rendered
 * nowhere. An unrecognised one is `payment_required`, the arm whose remedy is a door somebody can
 * act on rather than one that reads as our fault.
 */
function reasonOf(value: unknown): AccessRefusedFacts["reason"] {
  return value === "suspended" ? "suspended" : "payment_required";
}

/**
 * Narrow a lifecycle block, or answer `undefined`.
 *
 * `undefined` is the OLD-SERVER answer and the unknown-state answer alike, and both must land in
 * the same place: the wall says the undated thing it has always said rather than a date somebody
 * would plan around. Rendering a state this build does not know would put a screen on a phone
 * with nothing on it a person can act on, which is worse than the honest older sentence.
 */
export function lifecycleOf(value: unknown): AccountLifecycle | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const state = raw.state;
  if (typeof state !== "string") return undefined;
  if (!(LIFECYCLE_STATES as readonly string[]).includes(state)) return undefined;
  const reason = raw.closedReason;
  return {
    state: state as AccountLifecycle["state"],
    closedReason:
      typeof reason === "string" && (CLOSED_REASONS as readonly string[]).includes(reason)
        ? (reason as AccountLifecycle["closedReason"])
        : null,
    graceUntil: isoOrNull(raw.graceUntil),
    trialEndsAt: isoOrNull(raw.trialEndsAt),
    closedAt: isoOrNull(raw.closedAt),
    erasureAt: isoOrNull(raw.erasureAt),
    erasedAt: isoOrNull(raw.erasedAt),
    formerlyPaid: raw.formerlyPaid === true,
  };
}

/** Why access was refused, and where the person can put it right. The API's words, narrowed. */
export interface AccessRefusedFacts {
  reason: "payment_required" | "suspended";
  manageUrl?: string;
  /**
   * WHAT HAPPENED AND WHEN. Absent from a server that predates the wall, and absent is not
   * "nothing happened": the screen then says the undated thing it has always said.
   */
  lifecycle?: AccountLifecycle;
  /** Where the settings document is served. Absent = no export door here, so none is offered. */
  exportPath?: string;
}

/**
 * The 402's `details`, narrowed — or `null` where this is not a refusal this client may act on.
 *
 * Pure, and the whole judgment: the status, the envelope's CODE and every field. A body that is
 * not JSON, or a 402 carrying another code, answers `null` — a refusal this build cannot read is
 * not one it may put a wall up for.
 */
export function refusalFactsOf(status: number, bodyText: string): AccessRefusedFacts | null {
  if (status !== ACCESS_REFUSED_STATUS) return null;
  let env: { code?: unknown; details?: unknown } | undefined;
  try {
    env = (JSON.parse(bodyText) as { error?: { code?: unknown; details?: unknown } } | null)?.error;
  } catch {
    return null;
  }
  if (env?.code !== ACCESS_REFUSED_CODE) return null;
  const d = (env.details ?? {}) as {
    reason?: unknown; manageUrl?: unknown; lifecycle?: unknown; exportPath?: unknown;
  };
  const url = typeof d.manageUrl === "string" && d.manageUrl.length > 0 ? d.manageUrl : undefined;
  const lifecycle = lifecycleOf(d.lifecycle);
  const exportPath =
    typeof d.exportPath === "string" && d.exportPath.startsWith("/") ? d.exportPath : undefined;
  return {
    reason: reasonOf(d.reason),
    ...(url ? { manageUrl: url } : {}),
    ...(lifecycle ? { lifecycle } : {}),
    ...(exportPath ? { exportPath } : {}),
  };
}

/* ── the one slot the shell reads ─────────────────────────────────────────────────────────── */

type ShellAccess = {
  readonly profile: { readonly id: string };
  readonly lifetime: AbortSignal;
  readonly standalone: boolean;
};

let entered: ShellAccess | null = null;
let locked: AccessRefusedFacts | null = null;
let accessSequence = 0;

/** Access reads and independently published wall decisions share this order. */
export function nextAccessSequence(): number {
  return ++accessSequence;
}

export function isCurrentAccessSequence(sequence: number): boolean {
  return sequence === accessSequence;
}

/** The legacy transport has no lifetime. Each shell transport belongs to one entered session. */
export function accessSessionIsCurrent(lifetime?: AbortSignal): boolean {
  return entered?.lifetime === lifetime && lifetime?.aborted !== true;
}

export function enterShellAccess(session: ShellAccess): void {
  nextAccessSequence();
  entered = session;
  openAt = null;
  const restore = () => {
    if (accessSessionIsCurrent(session.lifetime) && locked === null &&
        storedVerdict(session.profile.id) === "closed") {
      raiseAccessLock({ reason: reasonOf(undefined) });
    }
  };
  const previous = locked;
  locked = null;
  if (!session.standalone && verdictsReady()) restore();
  if (previous !== null && locked === null) tell();
  if (!session.standalone && !verdictsReady()) void verdictsSettled().then(restore);
}

export function leaveShellAccess(session: ShellAccess): void {
  if (entered !== session) return;
  entered = null;
  openAt = null;
  clearAccessLock();
}
const watchers = new Set<(facts: AccessRefusedFacts | null) => void>();

/** What the wall is rendering, or `null` while the app is the app. */
export function accessLock(): AccessRefusedFacts | null {
  return locked;
}

/** Subscribe to the slot. Returns the unsubscribe; every subscriber is told, unlike the browser's. */
export function onAccessLock(watch: (facts: AccessRefusedFacts | null) => void): () => void {
  watchers.add(watch);
  return () => { watchers.delete(watch); };
}

function tell(): void {
  for (const watch of [...watchers]) {
    // A watcher that throws must not stop the others hearing, and must never replace the
    // refusal with its own failure.
    try { watch(locked); } catch { /* the slot is set either way */ }
  }
}

/**
 * RAISE THE WALL — and it does not come down on its own.
 *
 * A LATER 200 CLEARS NOTHING (the browser shell's rule): a refused account's own reads still
 * answer, and a cached page answering 200 behind the wall would flicker the app back for somebody
 * whose account is closed. Signing in again clears it ({@link clearAccessLock}), and so does the
 * service's own fresh `access: "open"` answer ({@link liftAccessLock}); nothing else does.
 *
 * The NEWEST facts win while it stands: a later closure's date replaces the first one heard.
 */
export function raiseAccessLock(facts: AccessRefusedFacts, sequence = nextAccessSequence()): void {
  if (!isCurrentAccessSequence(sequence)) return;
  openAt = null;
  if (entered !== null && !entered.standalone) recordVerdict(entered.profile.id, "closed");
  locked = facts;
  tell();
}

/**
 * Take the wall down. The ONE caller is the connection layer, at the moment a session is
 * established — on this surface, signing in again is the gesture that clears it.
 */
export function clearAccessLock(): void {
  nextAccessSequence();
  if (locked === null) return;
  locked = null;
  tell();
}

/**
 * HOW LONG A 402 IS DISBELIEVED AFTER AN OPEN VERDICT — the service's own verdict cache
 * (`ACCESS_TTL_MS`, `packages/db/src/entitlements-client.ts`). Another API instance may still
 * hold the old refusal that long, and its 402 must not re-raise a wall that has just lifted.
 */
export const STALE_REFUSAL_MS = 60_000;

let openAt: number | null = null;

/**
 * THE SERVICE SAID `access: "open"` on the fresh read — the one thing besides signing in again
 * that takes the wall down (ruled 2026-09-26; `net/account.ts` is the only caller). It also
 * opens the window in which a 402 is a stale cache rather than a closure.
 */
export function liftAccessLock(now: number = Date.now(), sequence = nextAccessSequence()): void {
  if (!isCurrentAccessSequence(sequence)) return;
  openAt = now;
  if (locked === null) return;
  locked = null;
  tell();
}

/** Is a 402 heard now inside the window an open verdict opened? */
export function refusalIsStale(now: number = Date.now()): boolean {
  return openAt !== null && now - openAt >= 0 && now - openAt < STALE_REFUSAL_MS;
}

/** Tests only: forget the slot AND every watcher, so one case cannot see another's. */
export function resetAccessLockForTests(): void {
  nextAccessSequence();
  entered = null;
  locked = null;
  openAt = null;
  watchers.clear();
}

/* ── the wrap ─────────────────────────────────────────────────────────────────────────────── */

/** A fresh access read can be superseded while its authenticated request is in flight. */
export const ACCESS_READ_CURRENT = Symbol("accessReadCurrent");

/** The loose-init fetch shape this app's transports all have (`net/bearer.ts#FetchLike`). */
type FetchLike = (url: string, init?: unknown) => Promise<Response>;

/**
 * Wrap a paired session's transport so a 402 raises the wall once, for the whole app.
 *
 * The body is READ AND REBUILT rather than cloned, which is React Native's shape and not a
 * preference: this runtime's `Response` is `whatwg-fetch`'s, whose `body` property does not exist,
 * so a copy made from it arrives EMPTY. Only a 402 pays for it.
 *
 * A read that throws says NOTHING — no wall, the original response returned, the caller's own
 * handling of the 402 intact.
 */
export function withAccessLock(
  inner: FetchLike,
  mayPublish: (url: string) => boolean = () => accessSessionIsCurrent(),
): FetchLike {
  return async (url, init) => {
    const options = init as (RequestInit & { [ACCESS_READ_CURRENT]?: () => boolean }) | undefined;
    const readCurrent = options?.[ACCESS_READ_CURRENT];
    let request = init;
    if (readCurrent !== undefined) {
      const { [ACCESS_READ_CURRENT]: _, ...transportInit } = options!;
      request = transportInit;
    }
    const belongsHere = () => options?.signal?.aborted !== true && mayPublish(url);
    const res = await inner(url, request);
    if (res.status !== ACCESS_REFUSED_STATUS || !belongsHere() || readCurrent?.() === false) return res;
    // Order the status before decoding its body, which can take another native turn.
    const stale = refusalIsStale();
    const sequence = nextAccessSequence();
    let text: string;
    try {
      text = await res.text();
    } catch {
      return res;
    }
    const facts = refusalFactsOf(res.status, text);
    // Inside the stale window the 402 is another instance's cached refusal, not a closure.
    if (facts !== null && !stale && belongsHere()) raiseAccessLock(facts, sequence);
    return new Response(text, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  };
}
