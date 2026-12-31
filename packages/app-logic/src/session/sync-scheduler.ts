import { WAKE_STREAM_REASK_MS, wakeDelay } from "./wake-delay.js";
import type { CalendarSetupAdapter } from "@ohmail/client-engine";
import type { CalendarHostTransport } from "@ohmail/client-engine/calendar-writes";
import type { MessageBodyWire, MutationAnswer } from "@ohmail/wire";
import {
  MutationRejectedError,
  SyncAbortedError,
  type EngineAdapter,
  type ListOlderFn,
  type MessageByIdFn,
  type PlaceSuggestTransport,
  type ListTrashFn,
  type StoreTimeline,
  type WithdrawSendAnswer,
  type OhmailEngine,
  type RestoreFromTrashFn,
  type SnapshotFn,
  type SyncParams,
  type SyncResponse,
} from "@ohmail/client-engine";
import { readOwnerMarker, type OwnerMarker } from "../storage/owner-cookie.js";
import { storageOwner } from "../storage/storage-owner.js";
import { refusalIsStale } from "./access-window.js";
import { browserOnlineNow } from "./browser-online.js";
import { subscribeSessionRevival } from "./session-truth.js";
import type { ResumeLane } from "./resume-lane.js";

/**
 * The wake signal this app did not have — `engine.start()` once was every
 * drain a tab ever performed. Three states: VISIBLE with a healthy SSE
 * stream — the stream is the wake, the poll drops to a safety cadence
 * ({@link WAKE_SAFETY_POLL_MS}); HIDDEN — no stream, one drain a minute
 * ({@link HIDDEN_POLL_MS}); stream REFUSED or failing — the 8 s poll,
 * a refusal asked again once a minute. The cadence is a FLOOR only
 * ever pulled earlier (`armFloor`). Push is a hint, never a data path:
 * with SSE dead this is byte-identical to poll-only (`test/sync-wake.test.ts`).
 */

/** What the shell may tell the user about the sync loop. Nothing else is exposed. */
export interface SyncStatus {
  /** No drain has yet completed for this engine — the mirror on screen may be partial. */
  bootstrapping: boolean;
  /** Consecutive failed drains. Zero after any success. */
  failures: number;
  /**
   * The loop has STOPPED and will not retry: the server refused this session in a way no
   * amount of waiting fixes (a revoked or deleted account, a 401/403) **and then refused it
   * again when asked**. Distinct from `failures > 0`, which is a mailbox that is still being
   * retried, and distinct from {@link SyncStatus.refused}, which is the same refusal before it
   * has been confirmed.
   */
  terminal: boolean;
  /**
   * Our API refused this session ONCE, and the claim has not been re-made. The shell must not
   * tell a signed-in user to sign in on this; it is published so the strip says the weaker true
   * thing ("Sync failed. Retrying.") instead of the stronger unverified one — and says
   * SOMETHING: a refusal answered with silence was once a half-hour silent outage. Mutually
   * exclusive with `terminal` by construction ({@link REFUSAL_CONFIRM_MS}). The status dedup
   * compares all four fields through {@link sameSyncStatus} — it used to miss this one and
   * survived only because `refused` happened to move with `failures`;
   * `test/sync-liveness.test.ts` guards both halves.
   */
  refused: boolean;
  /**
   * THE MARKER THIS WINDOW WAS CONFIRMED FOR HAS CHANGED, so the gate is `revoked` and the loop
   * has stood down. Not `terminal`: nothing was refused, and a fresh confirm undoes it.
   *
   * Published because standing down in SILENCE was the defect — a revoked gate takes no pages
   * and leaves a mutation queued while the page looks healthy. The sentence it drives names
   * the reload that fixes it, which is a recovery and not advice: `GET /auth/session` mints an
   * absent marker back.
   */
  ownerLost: boolean;
  /**
   * THE SERVICE REFUSED THIS ACCOUNT (`402 subscription_required`) and the loop has stood down:
   * no failure counted, no retry, no timer, until the account opens and {@link reviveStandingDown}
   * restarts it from its stored cursors. A fact about the account, not about the loop, so nothing
   * the strip says about sync is true of it. Optional: absent is `false`.
   */
  standingDown?: boolean;
}

/** A live engine before its first tick, and the permanent value for the demo. */
export const SYNC_SETTLED: SyncStatus = {
  bootstrapping: false,
  failures: 0,
  terminal: false,
  refused: false,
  ownerLost: false,
};
export const SYNC_BOOTSTRAPPING: SyncStatus = {
  bootstrapping: true,
  failures: 0,
  terminal: false,
  refused: false,
  ownerLost: false,
};

/**
 * Do two published statuses say the SAME thing to the shell? This is the dedup `engine.tsx`
 * uses to bail out of re-rendering the whole shell every eight seconds on a healthy tab, which
 * publishes an identical status on every settled drain.
 *
 * ALL FOUR FIELDS, deliberately. Comparing only `bootstrapping`, `failures` and `terminal` — as
 * `engine.tsx` once did inline — swallows a transition that moves only {@link SyncStatus.refused},
 * and the strip that reports an unconfirmed refusal would never appear. See that field's doc for
 * why the safety of the narrower comparison was a coincidence rather than a guarantee.
 */
export function sameSyncStatus(a: SyncStatus, b: SyncStatus): boolean {
  return (
    a.bootstrapping === b.bootstrapping &&
    a.failures === b.failures &&
    a.terminal === b.terminal &&
    a.refused === b.refused &&
    a.ownerLost === b.ownerLost &&
    (a.standingDown === true) === (b.standingDown === true)
  );
}

/**
 * How many consecutive failures the user hears about. One is a blip and the loop is back inside
 * two seconds; three is ~7 s at the 1/2/4 s ceilings, inside one backoff cap — with the network
 * down, the UI says so within a cap. It lives here because two surfaces read it: the strip and
 * the bootstrap counter, which must stop claiming progress at the same moment. A coded refusal
 * is not subject to it: {@link SyncStatus.refused} is published on the FIRST refusal, so the
 * strip speaks immediately — a statement our own API made about this identity is not a dropped
 * packet — while the strong claim (`terminal`) waits behind confirmation ({@link
 * REFUSAL_CONFIRM_MS}).
 */
export const SYNC_FAILURE_STREAK = 3;

/**
 * Eight seconds — the visible-tab cadence when NO wake stream is carrying the tab.
 *
 * Short enough that mail arriving while somebody is reading feels present, long enough that
 * a person who leaves the app open all day costs ~450 requests an hour rather than a
 * connection held open for sixty minutes of billed function time. With a healthy wake stream
 * the cadence relaxes to {@link WAKE_SAFETY_POLL_MS}; with the stream dead it is exactly this,
 * which is the "reliability unchanged with SSE dead" half of the wake slice's contract.
 */
export const POLL_MS = 8_000;

/**
 * A push this soon after a drain started is that drain's echo: the worker sends at most one push
 * per 2 s while the change log moves, so the tab's own write is pushed back about 2 s after the
 * drain the write already ran.
 */
export const PUSH_ECHO_MS = 3_000;

/**
 * The hidden cadence: one drain a minute, no stream held. Replaces "a
 * hidden tab performs ZERO syncs" on purpose — zero was the right floor
 * when every request was unaccompanied cost, and it bought a mailbox always
 * stale at the moment of return. A minute is the compromise: ~60
 * requests/hour keeps the mirror warm for the tab-switch that is coming,
 * an order of magnitude under a visible tab. The stream is closed while
 * hidden: a background tab must not pin a server connection whose whole
 * justification is somebody watching the screen.
 */
export const HIDDEN_POLL_MS = 60_000;

/**
 * The SAFETY cadence while a wake stream is open and healthy.
 *
 * Not a data path — the stream's `sync` frames are what make mail prompt — and not
 * decorative either: the server's push source is explicitly lossy (a suspended instance whose
 * LISTEN went with it). This poll bounds how stale that worst case can get to ninety seconds,
 * for ~40 requests/hour. A stream that stops delivering FRAMES is a different case and is not
 * left here: {@link WAKE_STREAM_SILENCE_MS} returns it to {@link POLL_MS}.
 */
export const WAKE_SAFETY_POLL_MS = 90_000;
/** First retry ceiling. Doubles per consecutive failure. */
export const BACKOFF_BASE_MS = 1_000;
/**
 * How long a press made before the server confirmed this mirror's account waits for the confirm
 * before it refuses. The confirm is one session read; past this the press says it could not act.
 */
export const PRESS_CONFIRM_WAIT_MS = 20_000;
/**
 * The degraded steady state, not an exhaustion point. A visible tab keeps retrying at up to
 * a minute apart forever: "gave up" is a state a mail client must never enter silently, and
 * the alternative to a slow retry is a mailbox that stays wrong until someone reloads.
 */
export const BACKOFF_CAP_MS = WAKE_STREAM_REASK_MS;

/**
 * How long a coded refusal must stand before the app calls it a revoked session. One coded 401 used to latch
 * `terminal` — a `role="alert"` telling a signed-in user to sign in on evidence one request old, which then
 * cleared itself. The first refusal now stops the poll and arms exactly one further ask this far out: success ⇒
 * nobody is told anything; the same refusal ⇒ the server re-made the claim. What this removes is refusals shorter
 * than a minute; a multi-minute alias window still reaches STOPPED, and the wake probe covers that one (a
 * hide/show clears a false latch). It is `BACKOFF_CAP_MS`, not a number of its own: one bounded retry unit to
 * reason about. And it is not the timer the terminal rule forbids: this is PRE-terminal and arms at most once per
 * episode — after the latch there is no timer at all.
 */
export const REFUSAL_CONFIRM_MS = BACKOFF_CAP_MS;

/**
 * How long a coded refusal must be SUSTAINED — re-made on every confirm ask — before `terminal` latches. Set
 * by an incident (live install, 2026-08-21): a ~6-minute deploy window answered coded 401s, the single
 * confirm ask landed inside it, and a valid subscriber sat behind "Sync stopped. Quit and reopen ohmail." — a
 * minute of corroboration cannot distinguish "revoked" from "mid-deploy". Ten minutes is past every deploy
 * blip measured here (5–6 min) with the genuine-revocation cost bounded: a revoked visible tab asks 1 +
 * sustain/confirm = 11 times over ten minutes, once per episode, then zero for ever (a healthy tab asks
 * ~450/h). Unchanged: `terminal` holds no timer, the wake probe disproves a stale latch, and non-coded
 * failures ride the ordinary backoff, which never gives up.
 */
export const REFUSAL_SUSTAIN_MS = 10 * 60_000;

/**
 * The smallest delay any retry may draw, whatever the jitter says. See {@link backoffDelay}.
 */
export const BACKOFF_MIN_MS = 250;
/**
 * The floor as a fraction of the current ceiling. A quarter keeps the useful half of full
 * jitter (a wide, decorrelated window) while making the floor grow with the outage.
 */
export const BACKOFF_FLOOR_RATIO = 0.25;

/**
 * Jitter over a doubling ceiling, with a FLOOR — `floor + random() * (ceiling - floor)`. Plain
 * full jitter (`random() * ceiling`) is false at the far end: the floor was zero at every
 * ceiling, so a permanently failing drain at the 60 s cap could draw 0 ms repeatedly — with a
 * permanent `410 CursorExpired` each drain costs two requests, so the degraded state a mail
 * client should sit in forever could spin at whatever rate the network allows, billed to an
 * abandoned tab. The floor is `max(250 ms, ceiling / 4)`, widening with the outage: [250 ms, 1
 * s] at first failure, [15 s, 60 s] at the cap. Full jitter's benefit is kept — N
 * knocked-offline tabs still do not return in a wave.
 */
export function backoffDelay(
  failures: number,
  opts: { base?: number; cap?: number; random?: () => number; min?: number } = {},
): number {
  const base = opts.base ?? BACKOFF_BASE_MS;
  const cap = opts.cap ?? BACKOFF_CAP_MS;
  const random = opts.random ?? Math.random;
  const ceiling = Math.min(base * 2 ** Math.max(0, failures - 1), cap);
  const floor = Math.min(ceiling, Math.max(opts.min ?? BACKOFF_MIN_MS, ceiling * BACKOFF_FLOOR_RATIO));
  return Math.floor(floor + random() * (ceiling - floor));
}

/* Aborting a drain between pages. `engine.syncOnce()` loops internally
   while `hasMore`; the scheduler decides whether a drain STARTS, and
   nothing decided whether it CONTINUES — a live→demo navigation left the
   discarded engine paging behind a zero-egress page. The page boundary is
   the engine's transport (`adapter.sync()`, once per page): a gate wraps
   the adapter and refuses the next page once the scheduler is gone or
   terminally refused; applied pages persist and the cursor resumes. The
   gate no longer reads visibility (a hidden tab is entitled to its drain).
   `mutate()` is NOT gated on cadence but IS on identity — refused
   RETRYABLY, so the verb is flushed later, not discarded. */

export { SyncAbortedError };

const isAborted = (err: unknown): err is SyncAbortedError => err instanceof SyncAbortedError;

/**
 * A READ was refused because this browser's session belongs to a different account than the mirror on screen. Not a
 * cancellation and not a network failure: a positive refusal. WHY IT IS ITS OWN CLASS AND NOT {@link
 * SyncAbortedError}: `SyncAbortedError` means "the drain stopped between pages", and the scheduler's own catch reads
 * it that way — no failure count, no report, no retry armed. A body fetch, a search or a page of older mail is none
 * of those things: it is one request a person made, and it has to surface to that person as a failure they can see
 * rather than be swallowed as a cancellation of a loop they never started. Reusing the sync class here would make the
 * scheduler's catch silently correct for the wrong reason and would put a false sentence ("aborted before the next
 * page") on a request that has no pages.
 */

/**
 * Every consumer already has a path for a rejected read — these are HTTP calls that can 500 — so this arrives as the
 * failure state that path already renders.
 */
export class ForeignSessionError extends Error {
  readonly code = "foreign_session";
  constructor(what: string) {
    super(`ohmail: refused ${what} — this browser's session now belongs to another account`);
    this.name = "ForeignSessionError";
  }
}

/**
 * The per-page continuation gate — built beside the engine's adapter,
 * claimed by the scheduler. A gate nobody has claimed never refuses ON
 * CADENCE, so the demo engine, the desktop bundle and a bare
 * `engine.start()` keep their timing. IDENTITY is the exception, and has to
 * be: a gate built for a NAMED mirror refuses to sync or mutate until
 * somebody says whose mailbox it is, claimed or not — the claim is about
 * when a loop may run, identity is about whose bytes these are. An
 * unclaimed gate that merged freely would leave `engine.start()` an ungated drain into a named mirror.
 */
/**
 * The two capabilities `EngineAdapter` does not declare. `snapshot` and
 * `listMessages` are structural in `@ohmail/client-engine` — the engine
 * reaches for them on the adapter and treats absence as a real answer — so
 * an object literal that omits one still compiles, and the demo is never
 * wrapped, so the loss shows up on the live path alone. Naming them in the
 * gate's own signature turns "the wrapper forgot" from a silent behaviour
 * change into something a reader checks against a list; the imported types
 * are the package's own, so a rename over there fails here.
 */
type GatedAdapter = EngineAdapter &
  Partial<CalendarHostTransport & CalendarSetupAdapter> & {
    snapshot?: SnapshotFn;
    listMessages?: ListOlderFn;
    /* The Trash pair, named here for the reason above and NOT as one field: the engine binds them
     independently, so an object literal that forwards the list and forgets the verb produces a
     Trash view whose every Restore button is dead — on the live path only. */
    listTrash?: ListTrashFn;
    restoreFromTrash?: RestoreFromTrashFn;
    /* History's month rail — structural like the rest; forgetting it leaves History on the mirror. */
    timeline?: () => Promise<StoreTimeline | null>;
    /* One message by id, for a link to mail the window evicted. */
    getMessage?: MessageByIdFn;
    suggestPlaces?: PlaceSuggestTransport["suggestPlaces"];
  };

/**
 * Whose mirror is this, and may it merge? `SyncResponse` carries no account identity, so whatever session
 * the jar held decided what landed in the mirror NAMED for the remembered account — and the confirm never
 * re-ran at `ready`, so a tab confirmed for A whose jar was rewritten to B merged B's log into A's
 * mirror. `holds` — may merge; `unconfirmed` — built CLOSED (a forgetting path syncs nothing; reads still
 * allowed — the warm open); `revoked` — the marker CHANGED since confirmation: reads refuse, the loop
 * disarms quietly; `contradicted` — the jar names somebody else or records an unconfirmed sign-out:
 * latches terminal. Absence ENDS a confirmation (any change revokes, A→B→A included); a refused sign-out
 * writes {@link OWNER_SIGNED_OUT}, which contradicts instead of reading as silence.
 */
export type SyncIdentity = "holds" | "unconfirmed" | "revoked" | "contradicted";

/**
 * May a reader ask the server for this account's bytes, given an identity? — the rule as one
 * function, so every door is the same door. There were two copies (the adapter's inline test
 * and `syncMayRead`), they agreed, and nothing made them agree — which is how `revoked` arrived
 * in one and not the other, and how the reach-past body door and the mailbox-facts poll kept
 * reading through a lapsed grant while the adapter refused. `unconfirmed` reads TRUE, the whole
 * subtlety: it is the ordinary warm open, the mail is the person's own, and refusing would
 * blank a mailbox already on screen for the length of a round trip.
 */
export function mayReadIdentity(state: SyncIdentity): boolean {
  return state !== "contradicted" && state !== "revoked";
}

export interface SyncGate {
  observeRows?(listener: (() => void) | null): void;
  /** The account this gate's mirror is named for; null for an un-named, in-memory engine. */
  readonly owner: string | null;
  /** Wrap the engine's transport. Call once, at construction, on the adapter you pass in. */
  guard(adapter: GatedAdapter): GatedAdapter;
  /** May this engine merge right now? Read before every request and at every page boundary. */
  identity(): SyncIdentity;
  /**
   * The server named this mailbox's account. Opens the gate when the name matches the mirror
   * the engine was built for, and wakes whatever registered through {@link SyncGate.onOpen}.
   */
  confirm(accountId: string): void;
  /** Run `cb` when the gate opens — the scheduler registers its `wake` here. */
  onOpen(cb: () => void): void;
  /**
   * Run `cb` when a REVOKED gate could plausibly be confirmed again — the marker has come back
   * to naming this mirror's account. The shell registers the session confirm here.
   *
   * Without it a revoked gate is a dead end: revocation is monotonic (by design — it must not
   * oscillate), `confirm` is the only way out, and nothing on a `ready` binding ever calls it,
   * because `ready` carries no owner and the confirm effect has long since finished. The tab
   * cleared its terminal strip when the contradiction went away and then sat there: no reads, no
   * sync, no mutations, no stream, and nothing on screen saying so.
   */
  onNeedsConfirm(cb: () => void): void;
  /**
   * Claim the gate for a scheduler's lifetime. There is deliberately no `release`: the
   * predicate a scheduler installs closes ITSELF once that scheduler is stopped (it reads the
   * scheduler's own `stopped` flag), so a teardown aborts its in-flight drain instead of
   * un-gating it. A remount simply claims again and its fresh predicate takes over.
   */
  claim(mayContinue: () => boolean): void;
}

/**
 * @param mirrorOwner the account this engine's mirror is NAMED for, or `null` for an
 * un-named, in-memory engine. There is deliberately NO DEFAULT: a defaulted owner would make
 * the permissive branch the one every caller gets by omission, which is the shape of failure
 * this repository keeps paying for — the shipped path becomes the one no test drives.
 */
export function createSyncGate(mirrorOwner: string | null): SyncGate {
  let rows: (() => void) | null = null;
  let mayContinue: (() => boolean) | null = null;
  /** The account the server named for this engine, or `null` while nobody has said. */
  let confirmedFor: string | null = null;
  /**
   * Has a confirmation been TAKEN BACK? The difference between "nobody has said yet" and
   * "somebody said, and then the world changed", which is the difference between a warm mirror
   * that may still answer its own reader and one that may not. Cleared only by a fresh confirm.
   */
  let revoked = false;
  const openers = new Set<() => void>();
  const reconfirmers = new Set<() => void>();
  /** Fired at most once per revocation, so a poll cannot turn into a confirm ladder per tick. */
  let askedToReconfirm = false;

  /**
   * What the marker said last time anybody looked. `undefined` means
   * nothing observed yet — not the same as `absent`: the first observation
   * establishes a baseline and cannot itself be a transition, or a gate
   * would revoke a confirmation it had just been given. Seeded at
   * construction for a named mirror, and the window that closes is real:
   * the gate is built in the same act that chooses which mirror to open,
   * so construction is when "what it said" is known — left to the first
   * `identity()` call, a change between those moments read as baseline rather than transition.
   */
  let lastSeen: OwnerMarker | undefined = mirrorOwner === null ? undefined : readOwnerMarker();

  /** Two markers, same meaning? The comparison a transition is defined against. */
  const sameMarker = (a: OwnerMarker, b: OwnerMarker): boolean =>
    a.kind === b.kind && (a.kind !== "account" || b.kind !== "account" || a.id === b.id);

  const identity = (): SyncIdentity => {
    // An un-named engine has no mirror on disk to pollute. The source guard pins that the
    // live path never passes `null`; this arm is the demo's and the desktop's.
    if (mirrorOwner === null) return "holds";

    const marker = readOwnerMarker();
    /*
     * The transition is the event, and reading is when it is noticed. A
     * cookie has no change event, so the only moment this gate can observe
     * the jar is when somebody asks it a question — and it is asked before
     * every request, at every page boundary and on every tick: exactly the
     * set of moments a stale answer could do damage. Revoking is a side
     * effect of a read, deliberately: the alternative is a separate
     * `poll()` somebody has to remember to call — the wiring-bug shape this
     * file's history is full of. Idempotent, and monotone (a revocation is undone only by `confirm`).
     */
    if (lastSeen !== undefined && !sameMarker(lastSeen, marker)) {
      lastSeen = marker;
      /*
       * ANY change revokes, including one arriving back at the confirmed account: an A→B→A round
       * trip leaves the marker reading as before — precisely the window in which a response issued
       * under B lands in A's tab; what was confirmed was "this browser is A's, NOW". And it does
       * not wait for a confirmation to exist: `confirmedFor !== null` sounds tidy and is a hole —
       * the gate spends the whole confirm ladder unconfirmed while a warm mirror's reads are
       * allowed, and a marker change in that window was seen and discarded while bodies kept
       * flowing. A change latches `revoked` on a named mirror always.
       */
      confirmedFor = null;
      revoked = true;
      askedToReconfirm = false;
    } else if (lastSeen === undefined) {
      lastSeen = marker;
    }

    // A sign-out this browser asked for and the server did not confirm. Not silence: a session
    // may still be live and it is not this window's to use. See `OWNER_SIGNED_OUT`.
    if (marker.kind === "signed-out") return "contradicted";
    if (marker.kind === "account" && marker.id !== mirrorOwner) return "contradicted";
    if (confirmedFor !== mirrorOwner) {
      if (!revoked) return "unconfirmed";
      /*
       * A REVOKED GATE WHOSE MARKER NAMES THIS MIRROR AGAIN CAN BE ASKED ABOUT.
       *
       * Revocation stays monotonic — this does not reopen anything, and only a server-confirmed
       * `confirm` does. What it does is wake the one thing that can ask, because on a `ready`
       * binding nothing else ever will: the confirm effect finished long ago and `ready` carries
       * no owner to re-compare. Once per revocation, so a tick cannot become a ladder.
       */
      if (marker.kind === "account" && marker.id === mirrorOwner && !askedToReconfirm) {
        askedToReconfirm = true;
        for (const cb of reconfirmers) cb();
      }
      return "revoked";
    }
    return "holds";
  };

  /**
   * The second rule: a contradicted browser reads nothing either. `sync`/`snapshot`/`mutate` require `holds` to
   * protect the DISK; the reads were left ungated on "A's ids 404 under B" — and the ids are the hole: a stopped
   * tab stays interactive, Search and Load-older ask for a LIST keyed on no id, B's session answers with B's rows,
   * and opening one supplies a valid B id to the body route — every byte on screen, nothing on disk (`POST
   * /sync/pull` is the same shape with a bill attached). So reads are gated on a DIFFERENT predicate:
   * `contradicted` — refuse (a present cookie naming somebody else is positive evidence); `unconfirmed` — allow
   * (absence is silence, the person is looking at their own mail, and refusing would dim the mirror — the flicker
   * this slice removes). @param what named so a console line says which door.
   */
  const refuseIfForeign = (what: string): void => {
    /*
     * `revoked` refuses alongside `contradicted`, and `unconfirmed` still does not. The three
     * are one question asked at three strengths: nobody has said yet (the warm open — the mail
     * is the person's own and refusing would blank it for a round trip); somebody said and the
     * world has since changed (the grant has lapsed, and what a read returns now is not this
     * window's business); the jar positively names somebody else or a refused sign-out.
     */
    // {@link mayReadIdentity} — the SAME function the non-adapter doors reach through
    // `syncMayRead`, not a second spelling of it. It was two spellings; they agreed, and nothing
    // held them together, which is how the fourth state ended up in one of them and not the other.
    if (!mayReadIdentity(identity())) throw new ForeignSessionError(what);
  };

  /**
   * One capability, wrapped so it asks {@link refuseIfForeign} before the
   * wire. `async` rather than a bare synchronous throw, not a style choice:
   * `adapter.fetchBody(id).catch(…)` without a surrounding `try` lets a
   * synchronous throw escape past its own error handling, so the refusal
   * would crash some call sites and be handled at others; an async wrapper
   * rejects, the one shape every consumer has a path for. Generic over the
   * signature so the capability's own types survive the wrap — a rename in
   * `@ohmail/client-engine` fails here rather than being erased into `any`.
   */
  const gatedRead =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>, what: string): ((...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      refuseIfForeign(what);
      const answer = await fn(...args);
      /*
       * And again when the answer lands: the check above is at REQUEST time, and mid-flight another
       * tab can rewrite the jar — the response belongs to whoever the jar named when the server read
       * it. One check, not two: capturing the marker at issue and comparing at arrival was written
       * and removed — every change it could detect is one `identity()` has already turned into
       * `contradicted`/`revoked` on this same line; a guard whose verdict is always somebody else's
       * cannot be watched fail. Not caught: a round trip inside one flight (A→B→A) — that needs the
       * server to name the account it answered for; filed as its own gap row.
       */
      refuseIfForeign(what);
      return answer;
    };

  /**
   * A page of the log, wrapped — `sync`'s own rule rather than
   * {@link gatedRead}'s. Two differences, both load-bearing: it requires
   * `holds`, not merely "not contradicted", because a page of the log is
   * written straight into the mirror on disk — the one thing an unconfirmed
   * engine may never do; and it rejects with {@link SyncAbortedError},
   * which the scheduler's catch reads as "the gate cancelled this drain" —
   * no failure count, no retry armed. A {@link ForeignSessionError} there
   * would be counted as a network failure and arm a backoff for a tab that has already stopped.
   */
  const gatedPage =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>, what: string): ((...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const refuse = (why: string): never => {
        throw new SyncAbortedError(`${what}: ${why}`);
      };
      if (identity() !== "holds") {
        refuse("this mirror's account is not the one this browser's session belongs to");
      }
      const page = await fn(...args);
      // {@link gatedRead}'s arrival rule, and a page needs it more than a read does: this one is
      // written STRAIGHT INTO the mirror on disk, where there is no tombstone for a row that
      // should never have arrived. Same question as the departure check, asked again — see
      // `gatedRead` for why a marker comparison beside it would be a guard that never decides.
      if (identity() !== "holds") refuse("the session changed while the page was in flight");
      return page;
    };

  /**
   * A PRESS THAT IS NOT A MUTATION — `gatedRead`'s wrapper on `mutate`'s rule. `holds`, not
   * `mayReadIdentity`: it changes the account's own server state and its answer is re-read into
   * the mirror, so an unconfirmed press could move somebody else's mail. A press in the warm open
   * WAITS for the confirm, bounded by {@link PRESS_CONFIRM_WAIT_MS}, since nothing is wrong yet.
   * It throws {@link ForeignSessionError}, not {@link MutationRejectedError}: there is no outbox
   * to hold it, so a refused press has not happened and the surface says so.
   */
  const confirmed = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        openers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      openers.add(done);
    });
  const gatedPress =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>, what: string): ((...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (identity() === "unconfirmed") await confirmed(PRESS_CONFIRM_WAIT_MS);
      if (identity() !== "holds") throw new ForeignSessionError(what);
      const out = await fn(...args);
      // The arrival check `gatedRead` carries, for the reason it carries it — with the press's own
      // stake: the answer is re-read straight into this mirror.
      if (identity() !== "holds") throw new ForeignSessionError(what);
      return out;
    };

  return {
    owner: mirrorOwner,
    observeRows(listener) {
      rows = listener;
    },
    identity,
    confirm(accountId) {
      confirmedFor = accountId;
      // A fresh server answer is what a revocation was waiting for. Cleared BEFORE `identity()`
      // is consulted below, or the gate would report `revoked` over the confirmation that had
      // just arrived and never wake anybody.
      revoked = false;
      // The marker as it stands at the moment of the confirmation IS the baseline this grant is
      // measured against. Without this the next read compares against a marker from before the
      // sign-in and revokes the confirmation on the spot.
      lastSeen = readOwnerMarker();
      // Only wake anybody if the confirmation actually opened the gate. A confirm naming
      // somebody else leaves it closed, which is the defence in depth behind that comparison:
      // the gate on
      // A's engine never opens for B even if the binding logic above it were ever softened.
      if (identity() === "holds") for (const cb of openers) cb();
    },
    onOpen(cb) {
      openers.add(cb);
    },
    onNeedsConfirm(cb) {
      reconfirmers.add(cb);
    },
    claim(next) {
      mayContinue = next;
    },
    guard(adapter) {
      const calendarSetup = adapter.calendarSetupTransport?.();
      return {
        // Kept reachable so "the live engine talks HTTP, the demo talks fixtures" stays an
        // assertion a test can make about the ENGINE rather than about this wrapper —
        // `test/engine-armed.test.ts` and `test/demo-zero-network.test.ts` both check exactly that, and a
        // gate that hid the transport would have quietly turned their control cases into
        // tautologies. See {@link transportOf}.
        transport: adapter,
        ...(calendarSetup
          ? {
              calendarSetupTransport: () => ({
                calendarWays: gatedPress(calendarSetup.calendarWays, "reading calendar connection options"),
                ...(calendarSetup.calendarConnections
                  ? {
                      calendarConnections: gatedPress(
                        calendarSetup.calendarConnections,
                        "reading calendar connections",
                      ),
                    }
                  : {}),
                connectCalendar: gatedPress(calendarSetup.connectCalendar, "connecting a calendar"),
                removeCalendarConnection: gatedPress(
                  calendarSetup.removeCalendarConnection,
                  "removing a calendar connection",
                ),
                checkCalendarConnection: gatedPress(
                  calendarSetup.checkCalendarConnection,
                  "checking a calendar connection",
                ),
                signInCalendarAgain: gatedPress(
                  calendarSetup.signInCalendarAgain,
                  "signing in to a calendar",
                ),
                setCalendar: gatedPress(calendarSetup.setCalendar, "saving a calendar"),
                ...(calendarSetup.saveCalendarSettings
                  ? {
                      saveCalendarSettings: gatedPress(
                        calendarSetup.saveCalendarSettings,
                        "saving calendar settings",
                      ),
                    }
                  : {}),
              }),
            }
          : {}),
        ...(adapter.setSuggestionDismissed
          ? {
              setSuggestionDismissed: gatedPress(
                adapter.setSuggestionDismissed.bind(adapter),
                "changing a calendar suggestion",
              ),
            }
          : {}),
        ...(adapter.calendarSettings
          ? {
              calendarSettings: gatedPress(
                adapter.calendarSettings.bind(adapter),
                "reading calendar settings",
              ),
            }
          : {}),
        ...(adapter.mailProposal
          ? { mailProposal: gatedPress(adapter.mailProposal.bind(adapter), "sending a calendar proposal") }
          : {}),
        ...(adapter.writeCalendar
          ? { writeCalendar: gatedPress(adapter.writeCalendar.bind(adapter), "saving a calendar change") }
          : {}),
        ...(adapter.retryCalendarWrite
          ? {
              retryCalendarWrite: gatedPress(
                adapter.retryCalendarWrite.bind(adapter),
                "retrying a calendar change",
              ),
            }
          : {}),
        ...(adapter.dismissCalendarWrite
          ? {
              dismissCalendarWrite: gatedPress(
                adapter.dismissCalendarWrite.bind(adapter),
                "dismissing a calendar change",
              ),
            }
          : {}),
        sync: async (params: SyncParams): Promise<SyncResponse> => {
          /*
           * IDENTITY FIRST, BEFORE THE CLAIM — and the order is the point. This refusal is
           * independent of whether any scheduler has claimed the gate, so the sentence above
           * ("a gate NOBODY has claimed never refuses") holds for the CADENCE predicate and
           * not for this one. An unclaimed gate on a named mirror still refuses to merge
           * another account's log; that is not a cadence question.
           */
          if (identity() !== "holds") {
            throw new SyncAbortedError(
              "this mirror's account is not the one this browser's session belongs to",
            );
          }
          if (mayContinue && !mayContinue()) {
            throw new SyncAbortedError("its sync loop was torn down or its session terminally refused");
          }
          const page = await adapter.sync(params);
          // {@link gatedRead}'s arrival rule. A delta page is written straight into the mirror on
          // disk, so an answer that turns out to have been issued under another session must not
          // be applied — and the mirror keeps no tombstone for a row that never belonged.
          if (identity() !== "holds") {
            throw new SyncAbortedError("the session changed while the page was in flight");
          }
          if (rows && Object.values(page.changes).some((group) => group.length > 0)) rows();
          return page;
        },
        /**
         * GATED ON IDENTITY, AND ONLY ON IDENTITY — which reverses one sentence of the rule above and leaves the rest
         * of it standing. "A mutation is the user's own intent and must reach the server whatever the tab is doing"
         * is still true of CADENCE: a hidden tab, a torn-down loop, a backoff — none of those may swallow a click. It
         * is not true of identity. A mutation's outcome is applied to the mirror when it returns, so sending A's
         * archive under B's session both acts on the wrong account's server state and writes the answer into A's
         * mirror. REJECTED AS RETRYABLE, deliberately: the engine keeps a retryable rejection queued under the same
         * idempotency key and flushes it once the gate opens, so the verb the person pressed happens exactly once,
         * under the right session, later.
         */

        /**
         * A plain `Error` here would be read as non-retryable and the overlay rolled back — the click silently
         * discarded, which is the worse failure of the two.
         */
        mutate: async (m, opts): Promise<MutationAnswer> => {
          const refuse = (): never => {
            throw new MutationRejectedError(
              "ohmail: this mailbox is not the account this browser is signed in to",
              { retryable: true },
            );
          };
          if (identity() !== "holds") refuse();
          const outcome = await adapter.mutate(m, opts);
          /*
           * AND AGAIN ON THE WAY BACK, which matters more here than anywhere else on this list.
           * A mutation's outcome is APPLIED to the mirror, so an answer issued under another
           * session both acted on the wrong account's server state and would write the result
           * into this one's. Retryable, as at the top: the verb stays queued under the same
           * idempotency key and is flushed once the gate opens, so the click happens exactly
           * once, under the right session, later.
           */
          if (identity() !== "holds") refuse();
          return outcome;
        },
        /**
         * CANCEL ASKS THE SERVER on `mutate`'s identity rule: under another session it would decide
         * the wrong account's key. Refused here it is `unreachable`, never a word the server did not
         * say, and the engine keeps the Cancel owed until the gate opens and it is asked again.
         */
        withdrawSend: async (key: string, draftId: string | null): Promise<WithdrawSendAnswer> => {
          if (identity() !== "holds") return { outcome: "unreachable" };
          const answer = await adapter.withdrawSend(key, draftId);
          return identity() === "holds" ? answer : { outcome: "unreachable" };
        },
        /**
         * Forwarded, not gated on cadence, refused when contradicted. A body fetch happens because somebody selected
         * a message, expanded a card, or opened a Screener row — the user's own intent, in a tab they are looking at,
         * bounded by that act: one request per message opened. The cadence gate exists to stop a DISCARDED engine
         * paging through a thirty-seven page bootstrap on behalf of nobody, a different shape of cost. Identity is
         * the other question, answered by `refuseIfForeign`: the id this request carries is only trustworthy while
         * the session answering it belongs to the mirror that supplied it — once the jar names somebody else, a list
         * this tab already rendered can hand the body route an id that IS valid, for them, and the reply is their
         * mail in full on this screen.
         */

        /**
         * Forwarded rather than omitted: a wrapper that dropped it would leave `adapter.fetchBody` undefined on the
         * LIVE path only (the demo is unwrapped), so every live account would render snippets again while the whole
         * suite stayed green — exactly the class of wiring bug the `transport` field below exists to keep visible.
         */
        fetchBody: gatedRead(
          // Every argument forwarded: an open's `{ urgent }` is its read's priority on the wire.
          (...args: Parameters<GatedAdapter["fetchBody"]>): Promise<MessageBodyWire | null> =>
            adapter.fetchBody(...args),
          "a message body",
        ),

        /*
         * The thread open — forwarded, not gated, and spread. `GET /messages/bodies?ids=…`:
         * every sibling of the conversation being opened in one request instead of one per
         * message. Not gated on cadence, on `fetchBody`'s own argument — it fires because
         * somebody opened a thread, bounded by that act, and is the LEAST speculative call on
         * this list (one request for what used to be N). Refused when contradicted, more
         * sharply: this one returns N bodies per call rather than one.
         */

        /**
         * Spread is the line that decides whether the batch ever happens outside the demo:
         * `OhmailEngine.hydrateThread` reads the capability structurally and falls back to asking per message when
         * absent — a fallback that works, converges and renders correctly, which is exactly what would make the
         * omission invisible. The demo is never wrapped, so a missing line here is N requests per thread on the LIVE
         * PATH ONLY with the whole suite green. Sixth capability, same trap, same guard:
         * `test/thread-bodies-wired.test.ts` builds the real engine through `createEngine` and counts the requests.
         * Unconditional would be the opposite failure: a `FixturesAdapter` claiming a batch endpoint it has no server
         * for, and `?demo=1` issuing a request on the first thread anybody opens.
         */
        ...(adapter.fetchBodies
          ? { fetchBodies: gatedRead(adapter.fetchBodies.bind(adapter), "a thread's message bodies") }
          : {}),
        ...(adapter.bodyPreloadLimit ? { bodyPreloadLimit: adapter.bodyPreloadLimit.bind(adapter) } : {}),

        /**
         * THE DRAFT'S OWN TEXT — `GET /drafts/:id`, forwarded, gated, spread, on the three rules
         * above. Missing from this literal until 0.19.2, and the absence was a real refusal rather
         * than a slower path: `readDraftBody` answers `null` without the capability, and
         * `openDraftDecision` reads `null` as "this client cannot get the text" and opens NOTHING.
         * So a live web account whose sync page carried a draft row without its body could not
         * open that draft at all, while the ungated desktop could — the live-path-only shape this
         * file's other paragraphs name, found by the derived census, not by a reader.
         */
        ...(adapter.fetchDraftBody
          ? { fetchDraftBody: gatedRead(adapter.fetchDraftBody.bind(adapter), "a draft's text") }
          : {}),
        ...(adapter.draftStands
          ? { draftStands: gatedRead(adapter.draftStands.bind(adapter), "how a draft stands") }
          : {}),
        ...(adapter.draftFromCreate
          ? { draftFromCreate: gatedRead(adapter.draftFromCreate.bind(adapter), "a draft's first save") }
          : {}),
        ...(adapter.draftUndoCreateFor
          ? {
              draftUndoCreateFor: gatedRead(
                adapter.draftUndoCreateFor.bind(adapter),
                "a draft's undo receipt",
              ),
            }
          : {}),

        /**
         * FORWARDED, NOT GATED ON CADENCE, REFUSED WHEN CONTRADICTED — `fetchBody`'s rule, both halves. One request
         * per settled query, from a tab the user is looking at, bounded by the act of typing; the cadence gate is
         * about a DISCARDED engine paging through a bootstrap on behalf of nobody, which this is not. And this is the
         * door the identity half was WRITTEN for. A search is the one read whose result is not keyed on anything this
         * mirror already holds: it asks the server for a list, so a foreign session answers it with a foreign list,
         * and the ids in that list then unlock every other read. See {@link refuseIfForeign}. SPREAD rather than
         * always defined, and that is the whole point: an adapter WITHOUT the capability must keep not having it,
         * because the surface reads absence as "this client cannot reach the archive" and says so.
         */

        /**
         * Defining it unconditionally would make the demo claim an archive it has no server for — and would do it on
         * the live path only, which is the wiring bug `transport` exists to keep visible.
         */
        ...(adapter.searchServer
          ? { searchServer: gatedRead(adapter.searchServer.bind(adapter), "a server-side search") }
          : {}),
        ...(adapter.searchPlaces
          ? { searchPlaces: gatedRead(adapter.searchPlaces.bind(adapter), "search folder counts") }
          : {}),
        ...(adapter.suggestPlaces
          ? { suggestPlaces: gatedRead(adapter.suggestPlaces.bind(adapter), "calendar place suggestions") }
          : {}),

        /**
         * THE ARCHIVE'S ADDRESS ARM — the same door, forwarded on the same terms: `GET
         * /search?address=&direction=from`, behind the address view. Every argument the paragraph above makes applies
         * unchanged: one request per opened view, from a tab the user is looking at; and the same identity half,
         * because this too asks the server for a LIST of ids rather than for something keyed on what the mirror
         * already holds. SPREAD, and forwarded SEPARATELY from `searchServer` rather than beside it in one condition.
         * Two capabilities, resolved independently by the engine, and an adapter can legitimately have one: pairing
         * them here would define this one on the strength of the other being present, which is exactly the shape that
         * makes a surface claim an archive it cannot reach — and it would do it only on the live path.
         */
        ...(adapter.searchAddressServer
          ? {
              searchAddressServer: gatedRead(
                adapter.searchAddressServer.bind(adapter),
                "a server-side address search",
              ),
            }
          : {}),

        /**
         * The worker doorbell — forwarded, not gated, and spread. `POST /sync/pull`: the "Pull new mail" press asking
         * the worker to scan IMAP now. Not gated on cadence: it fires on a deliberate press in a tab the user is
         * looking at, bounded by the act and by the route's own 5 s per-mailbox rate limit. Refused when
         * contradicted, and not about bytes: every read on this list can only SHOW the wrong account's mail; this
         * WRITES — the route stamps every mailbox on the answering session's account and wakes worker-side IMAP work,
         * so a press in a stale tab bills and acts on an account nobody in this tab is. Spread, not always-defined:
         * `OhmailEngine.pullAvailable()` is how the control decides to render at all, and a `FixturesAdapter` behind
         * a gate must not claim a doorbell it has no worker for.
         */

        /*
         * Forwarded at all is a REPAIR: the pull affordance shipped (2026-08-26) without it,
         * and `OhmailEngine.requestPull` reads an absent capability as "this world has no
         * worker to hurry" and returns null without touching the wire. So on the live path the
         * button rendered, the click ran, no request left the browser, nothing errored — a dead
         * control indistinguishable from a broken one, every suite green because every suite
         * builds engines from bare adapters; measured live on ohmail.app before this line
         * existed. `test/pull-wired.test.ts` builds the real live engine through `createEngine`
         * so deleting this line goes red.
         */
        ...(adapter.requestPull
          ? { requestPull: gatedRead(adapter.requestPull.bind(adapter), "a worker pull") }
          : {}),

        /**
         * The window's own failed pull, reported to the door's log — forwarded, gated like a read,
         * and spread. A request may not leave the browser under another account's session, even a
         * content-free one; a contradicted loop is terminal and has nothing to report anyway.
         */
        ...(adapter.reportSyncFailure
          ? {
              reportSyncFailure: gatedRead(
                adapter.reportSyncFailure.bind(adapter),
                "a window's sync-failure report",
              ),
            }
          : {}),
        /** A Search's timings for the door's log: forwarded and gated as the failure report above is. */
        ...(adapter.reportSearchPhases
          ? {
              reportSearchPhases: gatedRead(
                adapter.reportSearchPhases.bind(adapter),
                "a Search's timings report",
              ),
            }
          : {}),

        /**
         * The one-click unsubscribe — forwarded, refused when contradicted, and spread. `POST
         * /messages/:id/unsubscribe`: RFC 8058, performed server-side so the reader's IP and reading time never reach
         * the sender. Forwarded at all is a REPAIR, the third on this list: `OhmailEngine.unsubscribe` reads the
         * capability structurally and answers `null` when absent, and this method was not in the gate's literal — so
         * on the LIVE PATH every account got `null`, which `ScreenerView` mapped to the SUCCESS sentence: the control
         * rendered, the press ran, no request left the browser, and the person was told it had been done.
         * `test/sync-owner-gate.test.ts` builds the real engine through the gate and counts the request, so deleting
         * this line goes red.
         */

        /*
         * Refused when contradicted, on `requestPull`'s argument rather than `fetchBody`'s:
         * this does not read, it ACTS at a third party in the answering account's name — under
         * a foreign session it would unsubscribe somebody else's mail from somebody else's
         * list, irreversibly. Spread for the usual reason: the FixturesAdapter has no server,
         * the demo makes no external request, and an unconditional definition would put a live
         * control over fixtures.
         */
        ...(adapter.unsubscribe
          ? { unsubscribe: gatedRead(adapter.unsubscribe.bind(adapter), "an unsubscribe") }
          : {}),

        /**
         * A cold drain uses the snapshot as its first sync page. Gate each page on identity
         * so a session change during the drain cancels it without a failure count or retry.
         * The cadence gate on sync() still bounds the drain. Only forward snapshot when
         * the underlying adapter supports it, so fixtures never request a server snapshot.
         */
        ...(adapter.snapshot
          ? {
              snapshot: gatedPage(adapter.snapshot.bind(adapter), "the cold-start snapshot"),
            }
          : {}),

        /**
         * Reading past the end of the window — forwarded, not gated, and spread. `GET /messages?view=&cursor=`, the
         * companion to the windowed store: a page of the mail this client chose not to keep on disk. Not gated on
         * cadence: it fires when somebody scrolls to the bottom of a pile, one page per scroll, never speculative.
         * Refused when contradicted, for `searchServer`'s reason exactly: the second read that returns a LIST rather
         * than an answer about an id this mirror holds, so a foreign session answers with a foreign page of mail —
         * rendered in the pile, every id usable against the body route. Spread: `OhmailEngine.listOlderAvailable()`
         * decides whether the end of a list offers a control at all — unconditional would put "there is more, older
         * mail" at the bottom of the demo's Ohbox.
         */

        /**
         * Forwarded at all: without the line, a live windowed account reaches the end of its ninety-day window and is
         * told that is the end of their mail — the falsest sentence this app could put on a screen, said only in
         * production.
         */
        ...(adapter.listMessages
          ? { listMessages: gatedRead(adapter.listMessages.bind(adapter), "a page of older mail") }
          : {}),
        /* History's total and months: gated like the pages it places, spread like them. */
        ...(adapter.timeline
          ? { timeline: gatedRead(adapter.timeline.bind(adapter), "the mailbox's timeline") }
          : {}),
        ...(adapter.getMessage
          ? { getMessage: gatedRead(adapter.getMessage.bind(adapter), "one message by id") }
          : {}),

        /**
         * TRASH — FORWARDED, GATED, AND SPREAD, both of them: `listMessages`' rule three times over, and the reasons
         * are the same three: SPREAD: `OhmailEngine.trashAvailable()` decides whether the palette offers the row and
         * whether the chord works at all. Defining these unconditionally would put a Trash destination in the demo's
         * palette over fixtures that have no server to ask. GATED: a Trash page is somebody's deleted mail — the most
         * private list in the product — and the restore MOVES it. A foreign session must reach neither. TWO LINES:
         * the engine binds the pair independently, so forwarding one and not the other is a coherent program.
         * `trashAvailable()` asks for both, so a half-forward turns the feature off rather than half on — which is
         * the safe direction and is why the gate reports the pair.
         */
        ...(adapter.listTrash
          ? { listTrash: gatedRead(adapter.listTrash.bind(adapter), "your deleted mail") }
          : {}),
        ...(adapter.restoreFromTrash
          ? { restoreFromTrash: gatedRead(adapter.restoreFromTrash.bind(adapter), "restoring a message") }
          : {}),

        /**
         * Attachments — forwarded, not gated, and spread: three capabilities, one rule, `searchServer`'s for the
         * third time. Not gated on cadence: `listAttachments` is one indexed row read when a message is opened, and
         * the two byte methods fire on a click on a named file — gating them would mean a file that silently refuses
         * to open whenever the predicate happens to be false. Refused when contradicted: an id reached through a
         * foreign list opens a foreign file, and these three hand back its BYTES (`fetchAllAttachments` builds an
         * archive of them). Spread: `OhmailEngine.attachmentsAvailable()` requires both functions, and the strip
         * renders NOTHING when false — unconditional definitions would make a `FixturesAdapter` claim an attachment
         * service it has no server for.
         */

        /*
         * Forwarded at all: this object literal is the whole surface the engine sees. It is not
         * a Proxy, and the demo engine is never wrapped (`engine-config.ts` returns before
         * `guard`) — so a capability missing from THIS list is missing on the LIVE PATH ONLY:
         * `attachmentsAvailable()` would answer false for every paying account, the strip would
         * render nothing, and every unit test stays green because they construct engines from
         * bare adapters — the exact bug `transport` exists to keep visible.
         * `test/attachments-wired.test.ts` builds the real live engine through `createEngine`
         * so deleting any one of these three lines goes red.
         */
        ...(adapter.listAttachments
          ? { listAttachments: gatedRead(adapter.listAttachments.bind(adapter), "an attachment list") }
          : {}),
        ...(adapter.fetchAttachment
          ? { fetchAttachment: gatedRead(adapter.fetchAttachment.bind(adapter), "an attachment") }
          : {}),
        ...(adapter.fetchAllAttachments
          ? { fetchAllAttachments: gatedRead(adapter.fetchAllAttachments.bind(adapter), "every attachment") }
          : {}),
        ...(adapter.fetchForwardSource
          ? { fetchForwardSource: gatedRead(adapter.fetchForwardSource.bind(adapter), "an original message") }
          : {}),
        ...(adapter.fetchScheduledFiles
          ? {
              fetchScheduledFiles: gatedRead(
                adapter.fetchScheduledFiles.bind(adapter),
                "a scheduled letter's files",
              ),
            }
          : {}),
        /* The files of drafts on the account's server: the same rule, each of its calls behind the same gate. */
        ...(adapter.draftFiles
          ? {
              draftFiles: {
                kept: gatedRead(adapter.draftFiles.kept, "whether your server keeps the files of drafts"),
                announce: gatedRead(adapter.draftFiles.announce, "a draft's file"),
                piece: gatedRead(adapter.draftFiles.piece, "a draft's file"),
                read: gatedRead(adapter.draftFiles.read, "a draft's file"),
                remove: gatedRead(adapter.draftFiles.remove, "a draft's file"),
              },
            }
          : {}),
        /* Whether a forward's Remove is offered: forwarded, bound and spread on the same rule, or the
           live web never offers it while the bare-adapter suites stay green. */
        ...(adapter.forwardPartsAnnounced
          ? {
              forwardPartsAnnounced: gatedRead(
                adapter.forwardPartsAnnounced.bind(adapter),
                "whether your server sends only the files you kept",
              ),
            }
          : {}),
        /* Whether Send later may carry files: the same rule, or the live window never offers it. */
        ...(adapter.scheduleFilesAnnounced
          ? {
              scheduleFilesAnnounced: gatedRead(
                adapter.scheduleFilesAnnounced.bind(adapter),
                "whether your server keeps files for a later send",
              ),
            }
          : {}),

        /**
         * MAIL HELD AT THE GATE — the pair, forwarded and spread for the reasons above, and gated
         * at TWO strengths because they are two different acts. Neither was here before 0.19.2:
         * `refreshHeldReleases` returns at its first line without `heldReleases`, so no
         * `held_release_group` row ever reached a web mirror and the "held from senders you
         * already decided" panel could not render on the live web path — the desktop, which wraps
         * no gate, rendered it from the same server. `satisfies` accepted the omission because
         * both are optional, which is what the derived census below now closes.
         */
        ...(adapter.heldReleases
          ? { heldReleases: gatedRead(adapter.heldReleases.bind(adapter), "the mail held at your gate") }
          : {}),
        /* WHY A SENDER'S ROWS STAYED — the sender sheet's split. A read over the caller's own
           messages, gated like the held-mail read for the same reason. */
        ...(adapter.whyStayed
          ? { whyStayed: gatedRead(adapter.whyStayed.bind(adapter), "why some of a sender's mail stayed") }
          : {}),
        /**
         * THE PRESS IS GATED ON `holds`, not on `mayReadIdentity` — `mutate`'s rule, not
         * `gatedRead`'s. It records consent on the account's own rules and re-opens their backlog,
         * and its answer is re-read straight into the mirror; the warm open that makes an
         * unconfirmed READ correct makes an unconfirmed WRITE somebody else's mail moving. Not
         * `MutationRejectedError`: this is no engine mutation, there is no outbox to hold it, so
         * it refuses in the one shape every other door on this literal throws and the surface
         * already has a path for.
         */
        ...(adapter.releaseHeld
          ? { releaseHeld: gatedPress(adapter.releaseHeld.bind(adapter), "releasing mail held at your gate") }
          : {}),
        /* "NOT NOW" — the third of the pair's verbs, gated like the press: it writes the
           account's own dismissal record, and the re-read lands in this mirror. */
        ...(adapter.dismissHeldRelease
          ? {
              dismissHeldRelease: gatedPress(
                adapter.dismissHeldRelease.bind(adapter),
                "dismissing the held-mail offer",
              ),
            }
          : {}),
        /* OHBOX MAIL FROM SENDERS NOBODY DECIDED ABOUT — the pair, at the same two strengths and
           for the same reason: the read is a summary of the caller's own Ohbox, the press moves
           mail. Forwarded HERE rather than left to `satisfies`, which accepts an omission because
           both are optional — the omission the derived census in `sync-owner-gate.test.ts` closes. */
        ...(adapter.unscreened
          ? { unscreened: gatedRead(adapter.unscreened.bind(adapter), "the undecided senders in your Ohbox") }
          : {}),
        ...(adapter.screenUnscreened
          ? {
              screenUnscreened: gatedPress(
                adapter.screenUnscreened.bind(adapter),
                "screening mail from senders you have not decided about",
              ),
            }
          : {}),
        /* THE SCREENER'S QUEUE FROM THE STORE — a read of the caller's own held senders, gated like
           the two reads above. Without it the live web path would count the Screener off the
           windowed mirror, which is what this read exists to replace. */
        ...(adapter.screenerWaiting
          ? {
              screenerWaiting: gatedRead(
                adapter.screenerWaiting.bind(adapter),
                "the senders waiting in your Screener",
              ),
            }
          : {}),
        /* WHAT WAITS ON THE ORGANIZER — the caller's own requests, gated like the reads above. */
        ...(adapter.organizerRequests
          ? {
              organizerRequests: gatedRead(
                adapter.organizerRequests.bind(adapter),
                "what waits on the organizer",
              ),
            }
          : {}),
        /* WHAT THE SCREENER FILED ON ITS OWN, and Put back — a read of the caller's own filings and a
           press that moves mail, at the two strengths the pairs above take. */
        ...(adapter.autoFiled
          ? { autoFiled: gatedRead(adapter.autoFiled.bind(adapter), "what your Screener filed on its own") }
          : {}),
        ...(adapter.undoAutoFiled
          ? {
              undoAutoFiled: gatedPress(
                adapter.undoAutoFiled.bind(adapter),
                "putting back what your Screener filed",
              ),
            }
          : {}),
      } satisfies GatedAdapter & { transport: EngineAdapter };
    },
  };
}

/** The real transport behind a gate, or the adapter itself when it was never wrapped. */
export function transportOf(adapter: unknown): unknown {
  return (adapter as { transport?: unknown } | null)?.transport ?? adapter;
}

/**
 * Which gate belongs to which engine.
 *
 * The gate has to be built BEFORE the engine (it wraps the adapter the constructor takes) and
 * is needed AFTER it (the scheduler claims it), and `OhmailEngine` keeps its adapter private —
 * correctly; `packages/client-engine` is not the place to know about tabs. A `WeakMap` beside
 * the scheduler keeps the association without widening either boundary or threading the gate
 * through `createEngine`'s return type and every caller of it. Weak, so an abandoned engine and
 * its gate are collected together.
 */
const GATES = new WeakMap<OhmailEngine, SyncGate>();

/** Register the gate an engine was built with, and hand the engine back. */
export function registerSyncGate(engine: OhmailEngine, gate: SyncGate): OhmailEngine {
  GATES.set(engine, gate);
  return engine;
}

/**
 * THE SERVER NAMED THIS MAILBOX'S ACCOUNT — the one call that opens a named mirror's gate. Called from the confirm
 * effect's `owner` arm with the id `GET /auth/session` returned, for the warm engine once that comparison passes and
 * for the freshly built cold engine. Both BEFORE `setBinding`, so the first tick of the scheduler that binding starts
 * already sees an open gate rather than racing it. A no-op on an engine with no gate — the demo, the desktop's
 * host-built engine, a bare `new OhmailEngine`. Those have nothing to open and nothing on disk to protect.
 */
export function confirmSyncOwner(engine: OhmailEngine, accountId: string): void {
  GATES.get(engine)?.confirm(accountId);
}

/**
 * MAY THIS ENGINE STILL BE TRUSTED? — the same answer the gate gives its own adapter, for the doors that do not go
 * through an adapter at all. Two Cloud readers reach the API without touching `EngineAdapter`, so wrapping the
 * adapter cannot reach them: the reach-past body door (`older-body.ts`, a session-held fetch for rows beyond the
 * mirror window) and the mailbox-facts poll (`MailStateProvider`, `GET /mailboxes` every thirty seconds). Both keep
 * asking under whatever cookie the jar holds, and both publish what comes back — a foreign body rendered into the
 * pane, a foreign account's mailbox addresses and errors rendered into the strip and the From selector. One predicate
 * rather than a second spelling of it, deliberately: two ways to ask "is this still my account" is how the two come
 * to disagree, and the disagreement is invisible.
 */

/**
 * `holds` for an engine with no gate — the demo, the desktop's host-built engine, a bare `new OhmailEngine`. None of
 * them has a Cloud session to be wrong about.
 */
export function syncIdentityOf(engine: OhmailEngine | null | undefined): SyncIdentity {
  if (!engine) return "holds";
  return GATES.get(engine)?.identity() ?? "holds";
}

/** A write can be issued and its answer accepted only while its own engine still holds the account. */
export function confirmedSyncEngine(engine: OhmailEngine): OhmailEngine | null {
  return syncIdentityOf(engine) === "holds" ? engine : null;
}

/** The account this engine's mirror is named for; null for an engine with no named mirror (the demo's, a host-built one). */
export function mirrorOwnerOf(engine: OhmailEngine): string | null {
  return GATES.get(engine)?.owner ?? null;
}

/**
 * MAY A DIRECT READER ASK THE SERVER FOR THIS ACCOUNT'S BYTES? — the adapter's own rule, exported so the two doors
 * that do not go through an adapter cannot drift from it. They did drift. Both were written when the gate had three
 * states and tested `=== "contradicted"`; the fourth state arrived and neither moved, so a REVOKED gate — one whose
 * confirmation the marker has already outlived — went on being readable through the reach-past body door and the
 * mailbox-facts poll while the adapter beside them refused. Three spellings of one question is how two of them come
 * to disagree, which is the argument this file makes about `identity()` itself; this is the same argument applied one
 * layer out.
 */

/**
 * `unconfirmed` reads TRUE, deliberately and for the last time in this file: that is the ordinary warm open, the mail
 * is the person's own, and refusing there would blank a mailbox that is already on screen for the length of a round
 * trip.
 */
/**
 * ASK ME AGAIN WHEN A REVOKED MIRROR COULD BE CONFIRMED. The shell's own re-entry into the
 * session confirm; a no-op on an engine with no gate. See {@link SyncGate.onNeedsConfirm}.
 */
export function onSyncNeedsConfirm(engine: OhmailEngine | null | undefined, cb: () => void): void {
  if (!engine) return;
  GATES.get(engine)?.onNeedsConfirm(cb);
}

export function syncMayRead(engine: OhmailEngine | null | undefined): boolean {
  return mayReadIdentity(syncIdentityOf(engine));
}

/** The two globals this loop reads, narrowed so a test can hand it neither. */
interface VisibilitySource {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}
interface OnlineSource {
  addEventListener(type: "online", listener: () => void): void;
  removeEventListener(type: "online", listener: () => void): void;
}

/**
 * What the scheduler needs of an `EventSource`, and nothing it does not — a browser `EventSource` satisfies this
 * structurally, and a test drives a hand-made one with fake timers, which is the only way "no stream held while
 * hidden" can be believed. The events read are the protocol's own: `open` (headers arrived — drain once to cover
 * whatever committed while disconnected; it relaxes nothing, a buffering proxy sends headers and holds every frame),
 * `ready` and `ping` (frames that prove the stream delivers), `sync` (the server's content-free wake frame: drain
 * now), and `error`, whose meaning splits on `readyState` — {@link WAKE_STREAM_CLOSED} is a refusal
 * (`EventSource` stops reconnecting on any non-200; this module asks again at most once per
 * {@link WAKE_STREAM_REASK_MS}), anything else is a transient the browser is already retrying natively.
 */
export interface WakeStreamLike {
  readonly silenceMs?: number;
  readonly missed?: () => void;
  readonly hiddenGraceMs?: number;
  silent?(): void;
  settled?(): void;
  readonly readyState: number;
  addEventListener(type: "open" | "ready" | "ping" | "sync" | "error", listener: () => void): void;
  close(): void;
}

/** `EventSource.CLOSED` — the readyState after a terminal (non-200) failure. */
export const WAKE_STREAM_CLOSED = 2;
/** `EventSource.OPEN`. */
export const WAKE_STREAM_OPEN = 1;

/**
 * How long an OPEN stream may deliver no frame before it is closed as silent: twice the server's
 * heartbeat (`DEFAULT_SSE.heartbeatMs`, 15 s; each half pinned by its package's liveness test). A
 * buffering proxy or a half-open TCP keeps a stream open with nothing arriving.
 */
export const WAKE_STREAM_SILENCE_MS = 30_000;

/**
 * A REFUSED stream is asked for again after this long, from the next settled drain: the per-account
 * cap refuses while dead connections hold slots, and those free within the server's bounds. The
 * wall's own minute (the terminal probe's floor), so a flag-off host costs one refusal a minute.
 */
export { WAKE_STREAM_REASK_MS };

export interface SyncSchedulerOptions {
  /** Called on every settled tick and on the first one, with the value the UI renders. */
  onStatus?: (status: SyncStatus) => void;
  /**
   * A DRAIN IS IN FLIGHT — `true` as a tick takes the loop, `false` as it lets go, one pair per
   * tick and never nested (a tick that finds one running returns before this fires). It is not a
   * field on {@link SyncStatus} deliberately: that value is deduped so a healthy tab does not
   * re-render the shell on every cycle, and a bit that moves twice a cycle would end the dedup.
   * Its consumer is the strip's moving marks, which may mean nothing else.
   */
  onDraining?: (inFlight: boolean) => void;
  pollMs?: number;
  /** May bring forward a healthy foreground poll. */
  foregroundPollDelay?: (steadyMs: number, pollMs: number) => number;
  backoffBaseMs?: number;
  backoffCapMs?: number;
  random?: () => number;
  /** Defaults to `document` / `window`; `null` means "this environment has neither". */
  visibility?: VisibilitySource | null;
  online?: OnlineSource | null;
  /** Where a failed drain is reported. Defaults to `console.error`. */
  report?: (message: string, err: unknown) => void;
  /**
   * The engine's per-page abort gate. Defaults to the one `createEngine` registered for this
   * engine; pass it explicitly in a test that builds its own engine.
   */
  gate?: SyncGate | null;
  /**
   * Opens the wake stream — `() => new EventSource("/api/events")` on the live web build
   * (`engine-config.ts` decides). Absent or `null` ⇒ this scheduler is poll-only, which is
   * the desktop build (its API is the local sidecar, which serves no `/events`), the demo
   * (never scheduled at all), and every environment with no `EventSource`. Called on start
   * and again on each return to visibility; after a refusal, at most once per {@link WAKE_STREAM_REASK_MS}.
   * A factory that returns null switches this scheduler to polling.
   */
  wake?: (() => WakeStreamLike | null) | null;
  /** Wait for the stream's credentials before dialing. A false answer leaves the poll in charge. */
  waitForWake?: () => Promise<boolean>;
  /**
   * Hear the push wake (`engine-config.ts` `cloudPushWakes`): a visible tab drains at once, at most
   * once per poll period and never on a drain's echo; a hidden one keeps its cadence. Returns the
   * unsubscribe. A subscribe that throws leaves the tab polling.
   */
  pushWakes?: ((onWake: () => void) => () => void) | null;
  /** A confirmed write from another window against the same local engine. */
  localWakes?: (onWake: () => void) => () => void;
  /** The hidden cadence; {@link HIDDEN_POLL_MS} unless a test shrinks it. */
  hiddenPollMs?: number;
  /** The safety cadence under a healthy stream; {@link WAKE_SAFETY_POLL_MS} unless a test shrinks it. */
  wakeSafetyPollMs?: number;
  /** {@link WAKE_STREAM_SILENCE_MS} unless a test shrinks it. */
  wakeStreamSilenceMs?: number;
  /**
   * Hear every renewed session (a `204` from the refresh). Defaults to `session-truth.ts`'s
   * revivals, which only the Cloud build publishes; `null` hears none.
   */
  renewals?: ((cb: () => void) => () => void) | null;
  /**
   * The web's resume lane (`resume-lane.ts`, `engine-config.ts` `cloudLane`): on a return the
   * delta's drain reserves its lead and the stream is dialled after it. `null` (the default, the
   * desktop) keeps every return as it was: the stream first, then the drain.
   */
  lane?: ResumeLane | null;
}

/**
 * Is this refusal PERMANENT — will no retry ever succeed? The adapter already knows:
 * `HttpAdapter.rejectionOf` reads the wire's `retryable` (default `status >= 500 || 429`), so a
 * 401/403 arrives `retryable: false` and the loop ignored it. "Never gives up while the tab is
 * visible" is right for a mailbox merely unreachable and wrong for a revoked session or a
 * deleted account: that tab cannot be served at all, and every retry is an invocation billed
 * against an account with no entitlement (#10). Anything that is not a typed refusal — a
 * network error, a parse failure, an unknown throw — stays retryable: terminal is a positive
 * claim, made only when the server made it.
 */

/**
 * Corrected: `retryable === false` alone caught far more than a revoked session — anything non-5xx latched: a
 * platform 401 from deployment protection (HTML body ⇒ no envelope ⇒ `code: null`), a `DEPLOYMENT_NOT_FOUND` 404
 * mid-alias, any 400 from deploy skew, and a 403 `enrollment_incomplete` whose own middleware says the client must
 * NOT discard the session. Observed live: ohmail.app told a signed-in user "Sign in" while `/api/auth/session`,
 * `/api/sync` and `/api/mailboxes` all answered 200. So the claim is checked rather than asserted: `code !== null`
 * proves the refusal came from OUR envelope, and 401/403 is the only pair meaning "this identity cannot be served";
 * everything else stays retryable.
 */

/**
 * The narrowing is deliberately not sufficient alone — see `revalidating` and `refusedAt`: the live recurrence was an
 * app-shaped 401 on `/api/sync` that was merely TRANSIENT, and no classifier can tell a transient 401 from a
 * permanent one when it arrives. Only asking again can — done TWICE: before the claim is ever made ({@link
 * REFUSAL_CONFIRM_MS}), and on every wake after (`lastProbeAt`).
 */
function isTerminalRefusal(err: unknown): boolean {
  return (
    err instanceof MutationRejectedError &&
    err.retryable === false &&
    (err.status === 401 || err.status === 403) &&
    err.code !== null
  );
}

/** The service's own refusal of the ACCOUNT — our envelope's code, never a bare status. */
function isAccountRefusal(err: unknown): boolean {
  return err instanceof MutationRejectedError && err.status === 402 && err.code === "subscription_required";
}

/**
 * …and not a stale one: inside the window after an open verdict it is another instance's cached
 * refusal, the same decision the wall's sink reads (`access-window.ts`). The loop then neither
 * stands down (no wall would revive it) nor counts it: the account is open.
 */
function isAccessRefusal(err: unknown): boolean {
  return isAccountRefusal(err) && !refusalIsStale(storageOwner());
}

/** Every live loop's revive, so the shell can restart the ones a refusal stood down. */
const REVIVERS = new Set<() => void>();

/**
 * THE ACCOUNT IS OPEN AGAIN: every loop a `402` stood down drains now, from its stored cursors.
 * Called by the host that read the open verdict; a loop that is not standing down ignores it.
 */
export function reviveStandingDown(): void {
  for (const revive of [...REVIVERS]) revive();
}

/**
 * Start the sync loop for one engine. Returns the teardown. One timer, armed only after the previous drain has
 * settled: `setInterval` is the trap the Cloud API's `/events` route documents — under latency the ticks stack into a
 * queue of drains each observing a cursor the one before was about to move. This loop awaits the drain and only then
 * arms the next timeout, so the cadence is "eight seconds of quiet", never "eight seconds since the last attempt
 * began". A hidden tab holds no stream and drains once a minute: hiding closes the wake stream (a background tab must
 * not pin a server connection) and slows the timer to {@link HIDDEN_POLL_MS}; coming back is instant —
 * `visibilitychange` drains immediately and reopens the stream, as does `online` — and neither wake accelerates a
 * hidden tab past its cadence.
 */

/**
 * Teardown did not move, and the {@link SyncGate} exists for it: `stopped` cancels a drain between pages rather than
 * merely stopping to care — a live→demo navigation aborts the discarded live engine's drain instead of letting it
 * page on behind a page that promises zero egress. The gate deliberately no longer reads visibility: the loop that
 * STARTS a hidden drain cannot share a predicate with one that would cancel its second page. Everything funnels
 * through `syncOnce()` — its single-flight (`engine.ts`) returns the in-flight promise to a second caller, so a wake,
 * a retry and a mutation's read-your-writes drain never stack into two concurrent `/sync` requests; the 410
 * re-bootstrap stays inside the engine's own `drain()`, and this loop never touches the cursor.
 */

/**
 * `engine.hydrate()` is the one non-`syncOnce()` call: the other half of `engine.start()`, split out so the retry
 * path does not re-read the whole IndexedDB mirror on every backoff step — and called through the ENGINE, not
 * `engine.store`, because only the engine holds the listeners: a bare `store.load()` hydrates without publishing and
 * the cached mail stays invisible until a network round trip completes.
 */
export function startSyncScheduler(engine: OhmailEngine, options: SyncSchedulerOptions = {}): () => void {
  const pollMs = options.pollMs ?? POLL_MS;
  const hiddenPollMs = options.hiddenPollMs ?? HIDDEN_POLL_MS;
  const wakeSafetyPollMs = options.wakeSafetyPollMs ?? WAKE_SAFETY_POLL_MS;
  const wakeFactory = options.wake ?? null;
  const waitForWake = options.waitForWake;
  const base = options.backoffBaseMs ?? BACKOFF_BASE_MS;
  const cap = options.backoffCapMs ?? BACKOFF_CAP_MS;
  const random = options.random ?? Math.random;
  const report =
    options.report ??
    ((message: string, err: unknown) => {
      console.error(message, err);
    });
  const visibility =
    options.visibility !== undefined ? options.visibility : typeof document === "undefined" ? null : document;
  const online =
    options.online !== undefined ? options.online : typeof window === "undefined" ? null : window;
  const canReachNetwork = (): boolean => online === null || browserOnlineNow();

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /**
   * WHEN the armed timer is due to fire, on the monotonic performance.now clock a device
   * correction cannot move. Meaningless while `timer === null`.
   *
   * It exists so {@link armFloor} can tell "nothing is coming" from "something sooner is already
   * coming", which `timer !== null` cannot. See the floor's own block for what that cost.
   */
  let timerDueAt = 0;
  /** A drain is in flight. Guards the timer arithmetic, not the request — see `syncOnce()`. */
  let running = false;
  let hydrated = false;
  let bootstrapping = true;
  let failures = 0;
  /**
   * Set by a refusal the server made about this identity **and then re-made**. NO TIMER runs
   * while it is true.
   *
   * It is no longer "set once and never cleared": a single transient 401 bought permanent sync
   * death for the tab's lifetime, and a reload was the only recovery, while the banner told a
   * signed-in user to sign in. It is cleared by a successful probe (`revalidating`).
   *
   * And it is no longer set by the FIRST refusal either — that is `refusedAt`.
   */
  let terminal = false;
  /**
   * Why the loop is terminal, as two INDEPENDENT bits rather than one flag naming a winner.
   * `terminal` is their union, and both causes are real and unrelated: the SERVER refused this
   * session (sustained, its own statement about this account), or the cookie jar names somebody
   * else (this browser's state, which can change back). One flag could not compose: it said
   * "the current terminal is a contradiction's", so a server refusal that latched first was
   * overwritten by a later contradiction — and when the contradiction cleared, the release took
   * the SERVER's verdict with it. The gate stayed shut and nothing leaked; what disappeared was
   * a true sentence the person needed. Two bits, and a contradiction can only clear its own.
   */

  /**
   * The sequence that distinguishes them is real, which I claimed it was not. This shipped with no test and a
   * recorded argument that none was possible: a terminal loop holds no timer, so only `wake()`'s probe — floored at
   * `BACKOFF_CAP_MS`, guarded by `visible()` — can observe a marker change. The argument was wrong in an instructive
   * way: my attempt advanced past the cap before the SECOND wake and not before the FIRST, so the probe meant to
   * observe the contradiction was itself throttled — two identical published sequences, read as "no sequence exists"
   * rather than "my sequence did not run". `sync-owner-gate.test.ts`'s "a contradiction that comes and goes does not
   * erase the server's own refusal" is that sequence, with the cap before BOTH wakes: one flag red, two bits green. A
   * guard nobody has watched fail is not evidence — and neither is an argument that it cannot.
   */
  let terminalByServer = false;
  let terminalByIdentity = false;
  /** Re-derive the union after either bit moves. Never assign `terminal` any other way. */
  const settleTerminal = (): void => {
    terminal = terminalByServer || terminalByIdentity;
  };
  /** Stood down by a `402` — see {@link SyncStatus.standingDown}. Cleared only by the revive. */
  let standingDown = false;
  /**
   * WHEN a coded refusal arrived that has not been confirmed. Null when there is none. This is where the fact lives
   * between the two asks. The poll is stopped (a refusal is believed that far immediately: continuing to poll an
   * identity the server just refused is exactly the invocation the latch exists to prevent), one confirm drain is
   * armed at {@link REFUSAL_CONFIRM_MS}, and the published status carries `refused: true` so the strip says the
   * weaker true sentence rather than nothing and rather than "sign in". This replaces the claim `revalidating`'s doc
   * used to make — *"Latching stays IMMEDIATE — say so rather than go quiet"*. Latching the STRONG claim is no longer
   * immediate. The half of that sentence which still stands, and is the half that mattered, is "rather than go
   * quiet": the first refusal is still spoken about, in the same tick, in the sentence that is true of it.
   */
  let refusedAt: number | null = null;
  /**
   * WHEN the next confirm ask is due, while a refusal episode is open. A wake may re-arm what is
   * LEFT of the current window and never shorten it (#10); with the confirm now a cadence rather
   * than a single ask, "what is left" has to be tracked here — computing it from `refusedAt`
   * (the EPISODE's start) goes negative after the first confirm, and `Math.max(0, …)` of a
   * negative is an immediate ask, i.e. a wake that buys an invocation per window-flip.
   */
  let confirmDueAt = 0;
  /**
   * A single probe drain, permitted while `terminal`, to test whether the refusal still holds.
   *
   * A wake may ask once more, floored at one probe per {@link BACKOFF_CAP_MS}. Distinct from
   * `refusedAt`'s confirm drain in both direction and purpose: this one tries to DISPROVE a claim
   * already on screen, the confirm tries to establish one that is not.
   */
  let revalidating = false;
  /**
   * When the last probe was issued. The bound that keeps a revoked tab from becoming API cost with nobody behind it:
   * at most one probe per `BACKOFF_CAP_MS`, shared by ALL wake sources, because `online` can fire repeatedly on a
   * flaky network and a wake stream's `open` fires on every reconnect. Worst case for a revoked, visible,
   * focus-flapped tab is ~60 req/hr against a healthy tab's ~450. A hidden tab issues zero (`wake()` refuses to probe
   * a tab nobody is looking at — and terminal tabs hold no hidden-cadence timer either, so nothing else asks), and an
   * abandoned visible tab issues zero after the first — probes fire on wake EVENTS, never on a timer. A terminal-mode
   * timer would re-open the abandoned-tab hole this latch exists to close. That last sentence is about the
   * TERMINAL-MODE probe and is unchanged.
   */

  /**
   * `refusedAt`'s confirm drain does run on a timer, and it is not the thing being forbidden here: it is
   * pre-terminal, it arms at most once per refusal episode, and it ends in either a healthy poll or `terminal` with
   * no timer at all. An abandoned visible tab pays one extra request, once, for ever.
   */
  let lastProbeAt = 0;

  // No `document` at all (SSR, a non-browser host) is treated as visible: the hidden cadence
  // exists for hidden TABS, and something with no visibility model has none to hide.
  const visible = (): boolean => visibility === null || visibility.visibilityState === "visible";
  /** Would a wake drain now? `wake()` and the lane's reservation ask the same question. */
  const drainsOnWake = (): boolean => {
    if (stopped || standingDown || running) return false;
    if (terminal) return visible() && Date.now() - lastProbeAt >= BACKOFF_CAP_MS;
    return refusedAt === null && visible();
  };

  /**
   * "May a request be issued right now?" — the ONE predicate, read at every await boundary:
   * before a drain starts, after hydration's await, and — via {@link SyncGate} — before every
   * page of a drain already in flight.
   *
   * It DELIBERATELY does not read visibility any more (the wake slice's reversal): a hidden
   * tab is entitled to its once-a-minute drain, so hidden cannot also mean "refuse the next
   * page". What it still refuses is a torn-down scheduler and a terminally refused session,
   * for which no cadence is the right cadence.
   */
  // The gate refuses the engine's NEXT page whenever this scheduler would refuse a new drain.
  // Claimed and never released: the predicate closes itself via `stopped`, so a torn-down
  // scheduler cancels the drain it left behind rather than freeing it to keep paging.
  //
  // Looked up HERE rather than below `mayRequest`, because `mayRequest` now reads it.
  const gate = options.gate !== undefined ? options.gate : (GATES.get(engine) ?? null);

  /**
   * The CADENCE half: is this loop still entitled to make a request at all? Teardown and a terminally refused
   * session, exactly as before identity existed. Split out because the two halves need different ANSWERS. A caller
   * that only wants to know "am I still alive" must not be told "no" for an identity reason and silently return — the
   * identity cases have their own branch in `tick()`, which reports the contradiction and quietly stands down for the
   * unconfirmed one. Folding identity in here is what made the unconfirmed case return from inside the hydration
   * block with `bootstrapping` still true, so the strip claimed a bootstrap that was never going to happen.
   */
  const mayRunNow = (): boolean => !stopped && (!terminal || revalidating);

  const mayRequest = (): boolean => mayRunNow() && (gate?.identity() ?? "holds") === "holds";

  /** The wake stream, when this build has one and the tab is visible. */
  let stream: WakeStreamLike | null = null;
  let wakePreparation: "idle" | "waiting" | "deferred" = "idle";
  /**
   * The stream has DELIVERED A FRAME (ready, ping or sync) and has not since errored or gone
   * silent — the state that relaxes the poll. Never set by `open` alone.
   */
  let streamOpen = false;
  /** Closes an OPEN stream that has delivered nothing for {@link WAKE_STREAM_SILENCE_MS}. */
  let streamWatchdog: ReturnType<typeof setTimeout> | null = null;
  /**
   * Watchdog re-dials since the last visibility flip or `online`, whether or not the stream had
   * delivered; at most one. A proxy that holds frames, or passes one and then holds the rest, makes
   * the re-dial silent too, and each dial is a drain and a server invocation.
   */
  let watchdogRedials = 0;
  /** No stream can be built in this environment: poll-only for the session. */
  let streamDead = false;
  /**
   * When the stream was last REFUSED (`readyState` CLOSED after `error`: any non-200 — the flag
   * off, capacity, an auth refusal; `EventSource` exposes no status so they are one case). Asked
   * again from a settled drain once {@link WAKE_STREAM_REASK_MS} has passed, never sooner whatever
   * wakes arrive; cleared by an `open`. Nothing about auth is concluded from it — the poll path's
   * coded envelopes decide that, and only they.
   *
   * The stamp is the wall clock AND the monotonic one, taken together; the cooldown reads the
   * larger elapsed span, so a device clock correction that moves wall time backwards cannot freeze
   * the re-ask until the wall catches up, and sleep still counts through the wall's span.
   */
  let streamRefusedAt: { wall: number; perf: number } | null = null;
  /**
   * A wake arrived while a drain was in flight. Exactly ONE follow-up drain is armed when the
   * drain settles cleanly — a commit that landed after the in-flight drain's read would
   * otherwise wait out the whole safety cadence. One, not N: the follow-up reads everything.
   */
  let pendingWake = false;
  let pendingStream = false;
  const lane = options.lane ?? null;
  /** A return's hold on the lane's lead for its delta; released when that drain settles. */
  let reserved: (() => void) | null = null;
  const reserve = (): void => {
    if (lane !== null && reserved === null && canReachNetwork() && drainsOnWake()) reserved = lane.resume();
  };
  const unreserve = (): void => {
    const release = reserved;
    reserved = null;
    release?.();
  };
  /** A return's stream: dialled before the drain without a lane, after the delta's lead with one. */
  const wakeAndDial = (drain: () => void): void => {
    if (lane === null) {
      connectStream();
      drain();
      return;
    }
    reserve();
    drain();
    lane.afterLead(connectStream);
  };

  /**
   * MAY THIS WINDOW HOLD A SESSION-AUTHENTICATED STREAM RIGHT NOW? One spelling, read at four
   * points in the stream's life, because the stream is the one thing in this loop that keeps
   * acting after the moment it was created.
   */
  const identityHolds = (): boolean => (gate?.identity() ?? "holds") === "holds";

  let hiding: ReturnType<typeof setTimeout> | undefined;
  let unannounced: ReturnType<typeof setTimeout> | undefined;
  let announcements = 0;
  let sawRows = false;
  const announced = () => {
    announcements++;
    clearTimeout(unannounced);
    unannounced = undefined;
  };
  gate?.observeRows?.(() => {
    sawRows = true;
  });

  // A wake can drain a whole backlog. Judge only unrelated reads, once per
  // successful drain, and give the wake five seconds from the start of that read.
  const drain = async (fromStream: boolean) => {
    const generation = announcements;
    const missed = !fromStream && !bootstrapping && streamOpen ? stream?.missed : undefined;
    const started = missed ? performance.now() : 0;
    sawRows = false;
    const underWay = fromStream ? engine.readUnderWay() : null;
    if (underWay !== null) {
      // An edit's own read may have looked before this news, so it is not joined. What it answers counts here
      // like any other read: after a refusal nothing is asked again before its time.
      await underWay;
      if (stopped || standingDown || !identityHolds() || !canReachNetwork()) return;
      // Whatever was told meanwhile is in the read that starts now.
      pendingWake = false;
      pendingStream = false;
    }
    await engine.syncOnce();
    if (!stopped && missed && sawRows && generation === announcements && !unannounced) {
      unannounced = setTimeout(
        () => {
          unannounced = undefined;
          missed();
        },
        Math.max(0, started + 5000 - performance.now()),
      );
    }
  };

  const closeStream = (): void => {
    clearTimeout(hiding);
    const s = stream;
    stream = null;
    streamOpen = false;
    if (streamWatchdog !== null) {
      clearTimeout(streamWatchdog);
      streamWatchdog = null;
    }
    try {
      s?.close();
    } catch {
      /* closing a stream twice is not an event */
    }
  };

  const mayConnectStream = (): boolean => {
    if (streamDead || stopped || standingDown || stream !== null || !visible()) return false;
    if (streamRefusedAt !== null) {
      const wallMs = Date.now() - streamRefusedAt.wall;
      const perfMs = performance.now() - streamRefusedAt.perf;
      if (Math.max(wallMs, perfMs) < WAKE_STREAM_REASK_MS) return false;
    }
    /**
     * AND NOT WHILE THIS MIRROR'S IDENTITY DOES NOT HOLD: `/events` is a SESSION-authenticated stream and the server
     * emits the answering account's sequence on it. Opened without asking, a stale shell for A held a live
     * subscription to B's activity: content-free as mail goes, and still that account's metadata arriving in a window
     * that is not theirs, on a connection nobody in it opened. The gated tick downstream is what stops the mail being
     * merged, which is why this is a narrowing rather than a repair of a leak. It is also why it belongs here: the
     * stream is the one thing in this loop that is not a request, so nothing else in the file was ever going to ask
     * the question for it.
     */
    return identityHolds() && canReachNetwork();
  };

  const openStream = (makeStream: () => WakeStreamLike | null): void => {
    try {
      const s = makeStream();
      if (s === null) {
        streamDead = true;
        return;
      }
      stream = s;
      const watch = (): void => {
        if (streamWatchdog !== null) clearTimeout(streamWatchdog);
        streamWatchdog = setTimeout(
          () => {
            streamWatchdog = null;
            // A reconnect in flight (CONNECTING after `error`) is the error arm's to judge.
            if (stream !== s || stopped || s.readyState !== WAKE_STREAM_OPEN) return;
            s.silent?.();
            closeStream();
            armFloor();
            if (watchdogRedials >= 1) return;
            watchdogRedials += 1;
            connectStream();
          },
          options.wakeStreamSilenceMs ?? s.silenceMs ?? WAKE_STREAM_SILENCE_MS,
        );
      };
      /** A delivered frame: the stream is listening and the poll may relax. False when it was refused. */
      const onFrame = (): boolean => {
        if (stream !== s || stopped) return false;
        // A frame can arrive on a connection the browser re-established under a jar that has
        // since changed; the open check below is the first line and this is the second.
        if (!identityHolds()) {
          closeStream();
          return false;
        }
        if (s.readyState === WAKE_STREAM_OPEN) {
          streamOpen = true;
          watch();
        }
        return true;
      };
      s.addEventListener("open", () => {
        if (stream !== s || stopped) return;
        /*
         * ── ASKED AGAIN ON EVERY OPEN, BECAUSE NOT EVERY OPEN IS ONE WE ASKED FOR ──────────
         *
         * `connectStream` checks identity once, at construction. `EventSource` then reconnects
         * BY ITSELF after a transient failure — that is the whole of what the object does — and
         * the reconnect carries whatever cookies the jar holds at that moment, not the ones it
         * was opened with. So an open here can be a connection to another account's stream that
         * nothing in this window requested.
         */
        if (!identityHolds()) {
          closeStream();
          return;
        }
        announced();
        streamRefusedAt = null;
        // Headers only: the poll relaxes on the first FRAME, and the watchdog waits for one.
        watch();
        // Drain once on every open, not only the first: a reconnect (the server cycles streams
        // before its platform ceiling; a network blip) is a window in which wakes were missed,
        // and this is what closes it. Bounded by the server's retry hint, so it cannot storm.
        wakeFrom(true);
      });
      s.addEventListener("ready", () => {
        onFrame();
      });
      s.addEventListener("ping", () => {
        onFrame();
      });
      s.addEventListener("sync", () => {
        if (onFrame()) {
          announced();
          wakeFrom(true);
        }
      });
      s.addEventListener("error", () => {
        if (stream !== s || stopped) return;
        streamOpen = false;
        /**
         * AND THIS IS WHERE THE RECONNECT IS ACTUALLY PREVENTED: The error arm below deliberately leaves a CONNECTING
         * stream alive, because that is the ordinary transient failure and `EventSource` recovers from it on its own.
         * That recovery is exactly the hazard when the jar has changed in the meantime: the object re-dials with the
         * new session and the server binds the connection to that account. The safety poll's tick closes a
         * contradicted stream, but it runs on the relaxed cadence a tab with a live stream keeps — the reconnect
         * lands long before it. So the question is asked at the moment the reconnect is about to be armed. Closing
         * here is what makes the two checks above defence in depth rather than the only defence.
         */
        if (!identityHolds()) {
          closeStream();
          armFloor();
          return;
        }
        if (s.readyState === WAKE_STREAM_CLOSED) {
          // Non-200: EventSource will not reconnect; this module asks again a minute on, from a
          // settled drain. WHICH refusal it was is deliberately not asked (no status is exposed);
          // an auth-dead session is detected by the poll path's coded envelopes, never inferred
          // from a stream failure.
          closeStream();
          streamRefusedAt = { wall: Date.now(), perf: performance.now() };
        }
        // WHATEVER THE FAILURE — coded refusal, transport death, a reconnect that cannot land,
        // a mid-stream abort — the floor comes back to the cadence for the CURRENT state: a
        // timer armed at the safety cadence would otherwise honour a stream that is no longer
        // listening. Through `armFloor`, and never `arm`, because this fires once per reconnect
        // attempt and `arm` would restart the countdown each time — see the floor's block.
        armFloor();
      });
    } catch {
      // No EventSource in this environment, or a factory that cannot build a listenable
      // stream: this session is poll-only. The whole construction is inside the try so a
      // half-built stream cannot crash the scheduler that was promised push is only a hint.
      closeStream();
      streamDead = true;
    }
  };

  const connectStream = (): void => {
    if (!wakeFactory || wakePreparation === "waiting" || !mayConnectStream()) return;
    if (waitForWake === undefined) {
      openStream(wakeFactory);
      return;
    }
    wakePreparation = "waiting";
    const settled = (ready: boolean): void => {
      wakePreparation = ready ? "idle" : "deferred";
      if (ready && mayConnectStream()) openStream(wakeFactory);
    };
    void waitForWake().then(settled, () => settled(false));
  };

  gate?.claim(mayRequest);

  const publish = (): void => {
    if (stopped) return;
    // `ownerLost` is READ, not latched: the gate is the only owner of that state, and a flag
    // kept here would go on claiming a lost marker after a confirm had taken it back.
    options.onStatus?.({
      bootstrapping,
      failures,
      terminal,
      refused: refusedAt !== null,
      ownerLost: (gate?.identity() ?? "holds") === "revoked",
      standingDown,
    });
  };

  const disarm = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const arm = (ms: number, fromStream = false): void => {
    disarm();
    if (stopped || terminal || standingDown || !canReachNetwork()) return;
    timerDueAt = performance.now() + ms;
    timer = setTimeout(() => {
      timer = null;
      void tick(fromStream);
    }, ms);
  };

  /** Re-arm only when nothing sooner is already armed, never restarting a running countdown. */
  const armBy = (ms: number): void => {
    if (timer === null || timerDueAt > performance.now() + ms) arm(ms);
  };

  /** The cadence a SETTLED, healthy drain arms: the three-state model in one expression. */
  const steadyDelay = (): number => {
    if (!visible()) return hiddenPollMs;
    const steady = streamOpen ? wakeSafetyPollMs : pollMs;
    // A file that waits for its next ask is asked after a drain: one is due no later than that ask.
    const reaskAt = engine.reaskDueAt?.() ?? null;
    return reaskAt === null ? steady : Math.min(steady, Math.max(0, reaskAt - Date.now()));
  };

  /**
   * The poll floor, and why it may only ever be pulled earlier. A floor is a BOUND ON STALENESS. Every other timer in
   * this loop is a schedule — a cadence, a backoff step, a confirm window — and `arm()` is right for those: it
   * disarms and re-sets, the new schedule replacing the old. Re-arming a floor with it is a category error that
   * shipped: `arm()` throws away the running countdown, so a floor re-armed more often than its own period NEVER
   * FIRES. Measured in production: the stream's `error` handler re-armed the fast poll directly, and with
   * `/api/events` killed at the transport layer `EventSource` retried on the server's `retry: 3000` hint, firing
   * `error` every three seconds against an eight-second poll — one `/api/sync` in 210 seconds through ~100
   * reconnects, a 127-second-old mutation not on screen.
   */

  /**
   * The defect was not failing to re-arm — it re-armed seventy times — but that "re-arm" meant "restart the
   * countdown": the sicker the stream, the harder the floor was held down, invisible to a suite that fires one
   * `error` and waits.
   */

  /*
   * The rule: `armFloor()` GUARANTEES a drain is pending no later than the current state's
   * cadence and is otherwise a no-op. It never delays a drain already sooner, so it is safe on
   * every stream event, however many arrive. What it will not do is override paths that own
   * their timing for reasons stronger than staleness: a backoff (`failures > 0`) is a bounded
   * retry, and stomping it would turn one dead stream into an 8-second hammer on a mailbox that
   * is failing anyway; a refusal window is a contract with a claim the server made; `terminal`
   * deliberately holds no timer; and a running drain arms from its own settle, one line later,
   * at the same cadence this would have chosen.
   */
  const armFloor = (): void => {
    if (stopped || terminal || running || refusedAt !== null || failures > 0) return;
    armBy(steadyDelay());
  };

  /** A hidden tab never retries FASTER than its own cadence, whatever the backoff drew. */
  const pacedBackoff = (): number => {
    const d = backoffDelay(failures, { base, cap, random });
    return visible() ? d : Math.max(d, hiddenPollMs);
  };

  async function tick(fromStream = false): Promise<void> {
    if (stopped || running || standingDown) return;
    if (terminal && !revalidating) return;
    running = true;
    options.onDraining?.(true);
    try {
      if (!hydrated) {
        // `engine.hydrate()` and NOT `engine.store.load()`, which is what stood here. The two
        // read the same bytes; only one of them TELLS the UI. `load()` fires no listener, so the
        // device's copy of the mailbox landed in memory and the screen went on saying "Nothing in
        // your Ohbox." until the first `/sync` page arrived — the second of two serial round
        // trips, and the whole of what a slow connection makes visible. See `OhmailEngine.hydrate`.
        //
        // It also stops this loop reaching through the engine into its store, which was the seam
        // violation that made the omission possible in the first place.
        await engine.hydrate();
        hydrated = true;
        // RE-ASK AFTER THE AWAIT, BEFORE THE FIRST PAID REQUEST: `store.load()` opens IndexedDB and reads the whole
        // mirror; on a cold, large account that is hundreds of milliseconds to seconds, and it is the ONE await this
        // loop makes before its first `/sync`. The scheduler can be TORN DOWN underneath it — a live→demo navigation
        // swaps the engine and runs this cleanup, and the discarded LIVE engine then called `/sync` from behind a
        // page whose whole promise is that nothing leaves the tab. (This check used to cover a mid-hydration HIDE as
        // well; a hidden tab is now entitled to its drain, so teardown and terminal are what remain.) Hydration is
        // kept (`hydrated` stays true) — the mirror is loaded and re-reading it on the next wake would be pure waste.
        // Only the REQUEST is withheld.

        // The CADENCE half only — identity is answered below, where it can say which of its two closed states this
        // is.
        if (!mayRunNow()) {
          disarm();
          return;
        }
      }
      /**
       * WHOSE MAILBOX IS THIS, ASKED BEFORE EVERY DRAIN: On EVERY tick, not only the first. The check above runs
       * inside `if (!hydrated)`, so from the second tick onward nothing stood between the timer and `syncOnce()` —
       * and `syncOnce` reaches for `/sync/snapshot` first, which is deliberately UNGATED (a page-1 throw latches the
       * route unusable), so page one would leave the browser whatever the per-page gate said afterwards. The two
       * closed answers are told apart because they mean different things to a person:
       */

      /**
       * · `contradicted` — the jar names another account. That is positive evidence this tab is no longer the one
       *   it was, so the loop LATCHES terminal and the strip says so. This is the only cover for a `ready` tab whose
       *   browser signs into another account mid-use: the confirm's comparison answers once, and nothing re-runs it
       *   on a live binding. `wake()`'s terminal probe re-reads identity, so restoring the cookie self-heals.
       * · `unconfirmed` — nobody has said yet. Nothing is wrong, nothing is syncing, and the strip may not claim
       *   either: it disarms QUIETLY and waits for `onOpen`.
       */
      const owns = gate?.identity() ?? "holds";
      if (owns === "contradicted") {
        // The wake stream goes with it: it is session-authenticated, and a subscription this tab
        // opened for A must not go on receiving B's sequence. `connectStream` refuses to reopen
        // it while identity does not hold, so this is the close and that is the latch.
        closeStream();
        terminalByIdentity = true;
        settleTerminal();
        bootstrapping = false;
        disarm();
        publish();
        report(
          "ohmail: this browser now holds another account's session — this mailbox has stopped syncing; sign in again",
          new SyncAbortedError("the cookie jar names a different account than this mirror"),
        );
        return;
      }
      /**
       * `revoked` rides with `unconfirmed` HERE and not with `contradicted`, the opposite of the read gate — the two
       * answer different questions. "May this window act on the answer?" is no for a lapsed grant; "what should the
       * person be told?" is not "sign in again", because a marker changes on a sign-in elsewhere, a sign-out, a
       * rotation. So it disarms and waits for `onOpen`, as an un-confirmed gate does.
       */
      /**
       * QUIETLY was the half that was wrong, and the fix is not a stronger sentence: the status carries
       * {@link SyncStatus.ownerLost} for `revoked` alone and the strip says the weak true thing, whose reload is a
       * real recovery. `unconfirmed` stays silent — nobody has said anything yet.
       */
      if (owns === "unconfirmed" || owns === "revoked") {
        // Same as the contradiction arm: a lapsed grant is not a licence to keep listening.
        closeStream();
        /**
         * AND THE CONTRADICTION'S OWN LATCH IS RELEASED, because its cause is gone. `terminal` says "this tab can no
         * longer be served" and the strip says so out loud. When that claim was made because the jar named somebody
         * else, and the jar has since stopped naming them, the claim has outlived its evidence — and a sentence
         * stronger than its evidence is the defect this whole slice exists to remove. What is NOT released is a
         * `terminal` the SERVER caused: a sustained refusal is the server's own statement about this account, and a
         * marker changing underneath it does not withdraw it. Hence two cause bits rather than one flag: a
         * contradiction clears only its own, and a server refusal underneath it survives — which is what the single
         * flag got wrong. Nothing resumes here either way.
         */

        /**
         * The loop stays disarmed and quiet until a fresh confirmation opens the gate; this only stops it announcing
         * a stop it can no longer support.
         */
        terminalByIdentity = false;
        settleTerminal();
        bootstrapping = false;
        disarm();
        publish();
        return;
      }
      if (!canReachNetwork()) {
        disarm();
        closeStream();
        return;
      }
      await drain(fromStream);
      if (stopped) return;
      // What waits on the organizer is read on this cadence, floor-bounded; the engine owns no timer.
      engine.pollWaitingOnOrganizer?.();
      engine.reaskDueParts?.();
      // A drain that SUCCEEDED disproves the refusal, so the claim is withdrawn. `arm()` refuses
      // to set a timer while `terminal`, which is why this clears it BEFORE arming. A drain can
      // only have run with the gate holding, so there is no identity cause left to clear —
      // cleared anyway, because a bit whose invariant is "already false here" is a bit somebody
      // will make true one refactor from now.
      terminalByServer = false;
      terminalByIdentity = false;
      settleTerminal();
      revalidating = false;
      // …and an UNCONFIRMED refusal is withdrawn here too, or the next transient one an hour later
      // would find `refusedAt` still set, read itself as the confirmation, and latch on the first
      // request — the same defect, resurrected on the second occurrence and invisible to any test
      // that only drives one.
      refusedAt = null;
      failures = 0;
      bootstrapping = false;
      const steady = steadyDelay();
      arm(visible() ? (options.foregroundPollDelay?.(steady, pollMs) ?? steady) : steady);
      // A stream deferred for renewal can connect after a settled poll. A refused stream still waits a minute.
      if (stream?.settled && visible() && identityHolds()) stream.settled();
      if (streamRefusedAt !== null || wakePreparation === "deferred") connectStream();
      // THE EAGER BODY PASS, kicked from the one place that knows a drain just SETTLED cleanly.
      // Fire-and-forget: the settle must publish and re-arm without waiting on background
      // fetches, and the engine's pass never rejects (failures become per-id records). It lives
      // here and not inside `drain()` so a bare `syncOnce()` — a test, an embedder's own loop, a
      // discarded engine settling after teardown — never issues requests nobody asked for; and
      // it is a no-op on any engine that did not opt in (`eagerBodies`), which is every demo and
      // every embedder that has not adopted it.
      if (!stopped) void engine.prefetchRecentBodies();
    } catch (err) {
      if (stopped) return;
      if (isAborted(err)) {
        // The gate cancelled this drain between pages — a teardown racing the loop, or a
        // terminal latch landing mid-drain. Not a failure: no count, no report, no retry
        // armed; whatever cancelled it owns what happens next.
        disarm();
        return;
      }
      if (err instanceof MutationRejectedError && err.code === "network" && !canReachNetwork()) {
        disarm();
        closeStream();
        return;
      }
      if (isAccessRefusal(err)) {
        // THE ACCOUNT, NOT THE LOOP. Counted as nothing, retried never, and the stream closed:
        // the shell's wall is the sentence, and the revive is the only way back.
        standingDown = true;
        failures = 0;
        refusedAt = null;
        disarm();
        closeStream();
        return;
      }
      if (isAccountRefusal(err)) {
        // STALE (see above): retried at the current pace, neither counted nor reported.
        refusedAt = null;
        arm(pacedBackoff());
        return;
      }
      failures += 1;
      // INTO THE ENGINE'S OWN LOG, on every counted failure. `report` below reaches the window
      // console alone; on the desktop that console is closed, and a drain that rejected on every
      // attempt for a whole session left the engine log clean while the strip stayed red
      // (2026-09-21). The record is content-free and the call never throws or waits.
      engine.reportSyncFailure(err, failures);
      if (isTerminalRefusal(err)) {
        if (terminal || (refusedAt !== null && Date.now() - refusedAt >= REFUSAL_SUSTAIN_MS)) {
          // SUSTAINED (or a terminal-mode probe re-refused). The server has re-made this claim
          // on every confirm ask across {@link REFUSAL_SUSTAIN_MS} — longer than any deploy
          // window measured here — so it is believed: stop, hold no timer, and SAY so.
          // `terminal` is what lets the shell tell the difference between "your mailbox is
          // having a bad minute" and "this tab can no longer be served". `role="alert"`
          // re-announcing on a re-latch is correct — the claim was re-made by the server, not
          // repeated by us.
          terminalByServer = true;
          settleTerminal();
          refusedAt = null;
          revalidating = false;
          disarm();
          report("ohmail: this session can no longer sync — sign in again", err);
          return;
        }
        if (refusedAt !== null) {
          // RE-MADE, NOT YET SUSTAINED. A minute of corroboration cannot tell "revoked" from
          // "mid-deploy" — see {@link REFUSAL_SUSTAIN_MS} for the incident where it could not —
          // so the confirm cadence continues, bounded by the sustain window, and the strip keeps
          // saying "Sync failed. Retrying.", which stays true of every one of these asks.
          // Deliberately NOT re-reported: it is the same episode the first report named, and a
          // console line per confirm would be ten copies of one fact.
          confirmDueAt = Date.now() + REFUSAL_CONFIRM_MS;
          arm(REFUSAL_CONFIRM_MS);
          return;
        }
        // THE FIRST ONE — believed enough to stop polling, NOT enough to tell a signed-in user
        // that they are signed out. Confirm asks are armed at `REFUSAL_CONFIRM_MS` cadence until
        // the refusal has been sustained; the published status carries `refused`, so the strip
        // says "Sync failed. Retrying.", which is true — that retry is the timer below. It must
        // NOT fall through to the ordinary backoff: at `failures === 1` that is a ~1 s retry,
        // and a ladder of sub-minute asks inside the window is the unbounded-cost shape the
        // latch design rejected — every ask would be an invocation billed against an account
        // that may have no entitlement. The bounded cadence is priced in `REFUSAL_SUSTAIN_MS`'s doc.
        refusedAt = Date.now();
        confirmDueAt = Date.now() + REFUSAL_CONFIRM_MS;
        report("ohmail: the server refused this session — asking again before saying so", err);
        arm(REFUSAL_CONFIRM_MS);
        return;
      }
      // Anything that is not a coded refusal is not evidence ABOUT AUTHORIZATION, so it cannot
      // confirm one: a network error during the confirm window says nothing about whether the
      // session is still good, and reading it as corroboration is how a flaky connection would
      // start signing people out.
      refusedAt = null;
      // AUDIBLE, EVERY TIME. The predecessor of this loop swallowed the first rejection and
      // called it "the HTTP path retries on the next wake signal", with no wake signal in the
      // app — one throw, no request, no console entry, no error state.
      report(`ohmail: mailbox sync failed (attempt ${failures}) — retrying`, err);
      arm(pacedBackoff());
    } finally {
      running = false;
      unreserve();
      // The mark goes down wherever the tick ends — an early return, a refusal, a teardown
      // racing the drain — because the strip may not keep moving over a loop that let go.
      options.onDraining?.(false);
      publish();
      if (pendingWake) {
        pendingWake = false;
        const fromWake = pendingStream;
        pendingStream = false;
        // The queued follow-up, and only after a CLEAN settle in a state where an immediate
        // drain is legitimate: a failure's backoff owns the retry (honouring a wake there
        // would let a wake burst defeat the backoff), a refusal window owns its confirm, and
        // a hidden tab owns its cadence. The follow-up reads everything, so one is enough.
        if (!stopped && !terminal && refusedAt === null && failures === 0 && visible()) {
          arm(0, fromWake);
        }
      }
    }
  }

  /**
   * A drain NOW: the tab came back, the network did, or the stream said something committed.
   *
   * Every wake source funnels here — `visibilitychange`, `online`, the stream's `open` and
   * `sync` events — so the bookkeeping (refusal windows, terminal probes, the hidden cadence)
   * is applied once, identically, whatever woke us. A wake DURING a drain queues exactly one
   * follow-up (see `pendingWake`); a wake on a HIDDEN tab never accelerates it past its own
   * cadence — the hidden state's whole contract is "once a minute, whatever happens".
   */
  const wake = () => wakeFrom(false);
  const wakeFrom = (fromStream: boolean): void => {
    if (stopped || standingDown) return;
    if (running) {
      pendingWake = true;
      pendingStream ||= fromStream;
      return;
    }
    if (terminal) {
      // Probes are for tabs somebody is looking at, one bounded probe per wake. A transient refusal
      // must not outlive the transient, and a genuine one must not buy invocations (#10): the floor.
      if (!drainsOnWake()) return;
      lastProbeAt = Date.now();
      revalidating = true;
      void tick(fromStream).finally(() => {
        revalidating = false;
      });
      return;
    }
    if (refusedAt !== null) {
      // A coded refusal is waiting to be confirmed, and a wake does not get to ask early. The confirmation is a
      // cadence of asks spaced by `REFUSAL_CONFIRM_MS`; a tab somebody flips away from and back must not be able to
      // shorten the current window, or a two-second transient latches whenever the user happens to switch windows —
      // and it must not be able to buy invocations either (#10), which a wake-triggered drain per flip is exactly. So
      // this only RE-ARMS what is left of the CURRENT window — `confirmDueAt`, not `refusedAt + REFUSAL_CONFIRM_MS`,
      // which names only the FIRST window and goes negative after it, turning every later wake into an immediate ask.

      // (The timer normally survives a hide — the hidden state holds timers — but a stream `open` or an `online` flap
      // still lands here and must not move the ask.) Clamped at zero so a window that has already elapsed asks
      // immediately.
      arm(Math.max(0, confirmDueAt - Date.now()));
      return;
    }
    if (!drainsOnWake()) {
      // A hidden tab advances on its own cadence and nothing accelerates it: `online` firing
      // behind a hidden tab (a laptop rejoining wifi in a bag) must not buy a drain nobody is
      // there for. The timer is normally already armed; this only repairs the edge where a
      // wake finds a hidden tab with nothing armed at all.
      if (timer === null) arm(hiddenPollMs);
      return;
    }
    void tick(fromStream);
  };

  /**
   * Going hidden CLOSES THE STREAM and slows the pending poll to the hidden cadence; coming
   * back reopens the stream and drains at once. The refusal-confirm window is deliberately
   * left alone in both directions — its timing is a contract with the server's claim — and a
   * terminal tab holds no timer whatever the visibility does.
   */
  const onVisibility = (): void => {
    watchdogRedials = 0;
    clearTimeout(hiding);
    if (visible()) {
      wakeAndDial(wake);
    } else {
      if (stream?.hiddenGraceMs) hiding = setTimeout(closeStream, stream.hiddenGraceMs);
      else closeStream();
      // The hidden cadence is the one re-arm that legitimately pushes a drain OUT (8 s → 60 s),
      // so it cannot go through `armFloor`. It is no longer conditional on a timer already
      // being armed, though: that read as "slow down whatever is pending" and silently meant
      // "and if nothing is pending, leave the tab with no timer at all" — the same assumption
      // that starved the stream-error path. Hiding a tab must LEAVE it on a cadence, not
      // depend on having found one.
      if (!running && !terminal && refusedAt === null && !standingDown) arm(hiddenPollMs);
    }
  };

  const revive = (): void => {
    if (stopped || !standingDown) return;
    standingDown = false;
    publish();
    wakeAndDial(() => {
      void tick();
    });
  };
  REVIVERS.add(revive);

  /** Back online: the network changed, so a stream that was silent before may not be now. */
  const onOnline = (): void => {
    watchdogRedials = 0;
    wakeAndDial(wake);
  };

  /**
   * Heard on `window` in the capture phase, so before any `document` listener whatever the mount
   * order: the return's delta holds the lead before another surface's read reaches the lane.
   */
  const reserveOnReturn = (): void => {
    if (visible()) reserve();
  };
  const firstHearer = lane !== null && visibility !== null && typeof window !== "undefined" ? window : null;
  firstHearer?.addEventListener("visibilitychange", reserveOnReturn, true);
  visibility?.addEventListener("visibilitychange", onVisibility);
  online?.addEventListener("online", onOnline);
  /*
   * THE GATE OPENING IS A WAKE, and it is registered HERE rather than beside the `claim` above
   * for one mechanical reason: `wake` is a `const` declared further down, so a registration at
   * the claim site would read it in its temporal dead zone and throw on the first
   * `startSyncScheduler`. That is the "built, tested, unreachable" shape — the gate would open
   * and nothing would ever notice, and only a test that confirms AFTER the first tick could
   * see it. `sync-owner-gate.test.ts` case 1 is that test.
   */
  gate?.onOpen(() => {
    // AND A CONNECT: a warm load starts before the confirm, so the opener below is refused by
    // identity and nothing asked again until a hide and show. It checks visibility, identity and
    // a refused stream itself, so a flag-off server is still dialled at most once a minute.
    connectStream();
    wake();
  });

  /*
   * A RENEWED SESSION ANSWERS THE REFUSAL: a coded 401 waiting on its confirm was the lapsed access,
   * and a renewal that landed says the session holds, so the confirm drains now rather than at its
   * cadence. The episode stays open until a drain succeeds — a refusal re-made after a renewal
   * keeps its sustain clock. A drain in flight answers for itself (its transport renews).
   */
  const onRenewed = (): void => {
    if (stopped || running || refusedAt === null) return;
    disarm();
    void tick();
  };
  const renewals = options.renewals !== undefined ? options.renewals : subscribeSessionRevival;
  const stopHearingRenewals = renewals?.(onRenewed) ?? null;
  engine.onReaskArmed?.(armFloor);

  /*
   * THE PUSH FLOOR. The worker pushes about every 2 s while the change log moves (an import, the
   * organizer, the person's own triage), and an unfloored push drained a visible tab on each: four
   * times the poll's cost. A push drains at once only when no drain started in the last
   * PUSH_ECHO_MS and no push drained in the last poll period; otherwise it only makes sure a drain
   * is due within the poll period. Any other state is the ordinary wake's to floor.
   */
  let pushDue: () => boolean = () => true;
  const onPush = (): void => {
    if (stopped || failures > 0) return;
    if (terminal || refusedAt !== null || standingDown || !visible()) {
      wake();
      return;
    }
    if (Date.now() - engine.lastDriveAt() < PUSH_ECHO_MS || !pushDue()) {
      if (!running) armBy(pollMs);
      return;
    }
    pushDue = wakeDelay(pollMs);
    wake();
  };
  let stopHearingPushes: (() => void) | null = null;
  try {
    stopHearingPushes = options.pushWakes?.(onPush) ?? null;
  } catch (err) {
    // Push is a hint: a container that cannot be heard leaves the tab on its poll.
    report("ohmail: the push wake could not be heard — polling", err);
  }

  const stopLocalWakes = options.localWakes?.(wake);
  connectStream();
  publish();
  void tick();

  return () => {
    stopped = true;
    REVIVERS.delete(revive);
    gate?.observeRows?.(null);
    clearTimeout(unannounced);
    stopHearingRenewals?.();
    stopHearingPushes?.();
    stopLocalWakes?.();
    disarm();
    closeStream();
    // The eager body pass is fire-and-forget behind the drain and NOT gated (fetchBodies is a
    // deliberately ungated capability), so teardown has to stop it explicitly — a live→demo
    // navigation discards this engine, and a discarded engine prefetching a thousand bodies on
    // behalf of nobody is exactly the cost shape the gate exists to prevent on the sync side.
    engine.stopEagerBodies();
    engine.onReaskArmed?.(null);
    visibility?.removeEventListener("visibilitychange", onVisibility);
    online?.removeEventListener("online", onOnline);
    firstHearer?.removeEventListener("visibilitychange", reserveOnReturn, true);
    unreserve();
  };
}
