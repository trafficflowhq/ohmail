import type { EngineAdapter } from "../adapters/adapter.js";
import { UNJUDGED_WRITE_CODES, UPDATE_ANSWER_CODES } from "../adapters/refusal-shape.js";
import type { MirrorStore } from "../store.js";
import { MutationRejectedError } from "../types.js";
import { BODIES_IDS_MAX, type ServerAddressSearchFn, type ServerSearchFn, type StorePolicy } from "./server-wire.js";

/** Re-exported: every client imports these from here; the numbers and their reasons live in the core. */
export { STALE_RESUME_MS, BACKLOG_PAGE_LIMIT } from "@trafficflow/core/drain-policy";

/**
 * When this device last finished a drain. The engine's own clock on both sides of the comparison (`opts.now`),
 * never `serverTime`, so clock skew between machines cannot touch it.
 */
export const LAST_DRAIN_AT_META = "lastDrainAt";

/**
 * The `asOfSeq` of the snapshot whose rows this mirror holds. Written before the first row lands: the cursor moves
 * only with the last page, so after a crash this key alone says which rows are the prefix of an abandoned attempt.
 * See {@link OhmailEngine.runSnapshot}.
 */
export const SNAPSHOT_PREFIX_SEQ_META = "snapshotPrefixSeq";

/**
 * Which retention policy built this mirror. A policy that keeps more cannot bring back what an older one evicted,
 * so a mirror whose stamp is behind (or absent: older than the stamp) is owed one bounded re-hydration. See
 * {@link OhmailEngine.rehydrateForPolicy}.
 */
export const STORE_POLICY_GENERATION_META = "storePolicyGeneration";

/**
 * Bump only when a policy change keeps mail an older one evicted, and only together with a re-hydration that can
 * fetch that mail; a bump alone is a wasted walk on every mirror.
 */
export const STORE_POLICY_GENERATION = 2;

/**
 * A mailbox removal left this window short: the removed mailbox's newer mail had displaced older rows of the
 * others, and no delta names those again. Durable, so a reload still owes the refill; cleared by
 * {@link OhmailEngine.refillWindow}.
 */
export const WINDOW_REFILL_OWED_META = "windowRefillOwed";

/**
 * How much mail this reader has taken in ({@link OhmailEngine.receivedMessages}). Kept in the store the pages
 * advance the cursor in, so a reload or a second tab goes on counting where the import stands, not at the size of
 * the window.
 */
export const RECEIVED_MESSAGES_META = "receivedMessages";

/**
 * Each mailbox's recorded Sent folder as `[mailboxId, path]` pairs, read back by {@link OhmailEngine.hydrate} so
 * the first frame knows 'Envoyés' before `GET /mailboxes` answers. A wipe of the mirror takes it.
 */
export const SENT_FOLDERS_META = "sentFolders";

/**
 * `MirrorFreshness.asOf` is {@link LAST_DRAIN_AT_META} as it stands: the last completed drain, `null` exactly when
 * `state` is `"unknown"`. Surfaces format it and never read meta themselves.
 */
export type { FreshnessState, MirrorFreshness } from "@trafficflow/core/drain-policy";

/**
 * The Web Locks an engine asks about outbox owners, injected so a test can model tabs closing. `null`: this engine
 * stamps no owner and adopts nothing.
 */
export interface EngineLocks {
  request(name: string, options: { mode: "exclusive" }, callback: (lock: unknown) => Promise<unknown>): Promise<unknown>;
  query(): Promise<{ held?: ReadonlyArray<{ name?: string }> }>;
}

/** The browser's Web Locks, where it has them; `null` elsewhere (a webview without them, node). */
function defaultEngineLocks(): EngineLocks | null {
  const locks = (globalThis as { navigator?: { locks?: EngineLocks } }).navigator?.locks;
  return locks && typeof locks.request === "function" && typeof locks.query === "function" ? locks : null;
}

/** Schedules one asynchronous callback and returns a way to cancel it. */
export type EngineWakeScheduler = (delayMs: number, work: () => void) => () => void;

export interface EngineOptions {
  /** A draft's file is on its way to the server, or none is any more: a phone put away asks its system for the time to finish. */
  onFilesWorking?: (working: boolean) => void;
  /** Read only the standalone calendar feed and use its snapshot for boot and cursor recovery. */
  calendarOnly?: boolean;
  adapter: EngineAdapter;
  /** Override the default platform wake-up for an idle mirror with a sent reply awaiting its copy. */
  scheduleSentReplyCheck?: (delayMs: number, check: () => Promise<void>) => () => void;
  /** Override the default platform wake-up for a gathered repaint. */
  scheduleBurstNotify?: EngineWakeScheduler;
  /**
   * The first key of a search opens the way to the store ({@link OhmailEngine.warmSearch}). For the desktop window,
   * whose relay to a paired account drops an idle connection after 4 s; off when omitted.
   */
  warmSearch?: boolean;
  /**
   * Each search names its walker and question (`ServerSearchOpts.lane`), so the desktop's engine can drop an older
   * question's queued count. Omitted: the request the web, the phone and Cloud send.
   */
  searchSupersede?: boolean;
  /**
   * Who owns the outbox between tabs over one shared mirror ({@link OhmailEngine.adoptOrphanedOutbox}). Omitted:
   * the browser's `navigator.locks`. `null`: no ownership. A store no other engine shares never uses it.
   */
  locks?: EngineLocks | null;
  /**
   * Overrides the archive transport the adapter brings ({@link ServerSearchCapableAdapter}): for tests, and for a
   * host that reaches `/search` another way.
   */
  serverSearch?: ServerSearchFn;
  /** The address arm's override, on `serverSearch`'s rule and for its reasons. */
  serverAddressSearch?: ServerAddressSearchFn;
  /** Defaults to an in-memory mirror (SSR/tests); pass IndexedDbMirrorStore on web. */
  store?: MirrorStore;
  /**
   * How much of the mailbox to keep locally, enforced once at the end of each successful drain. Absent:
   * {@link DEFAULT_STORE_POLICY}, a window; `{ mode: "full" }` is said, never assumed.
   */
  storePolicy?: StorePolicy;
  /** Optional `?types=` filter for /sync. */
  types?: string[];
  /** Page size for the drain loop. */
  syncLimit?: number;
  /** A test seam over {@link STALE_RESUME_MS}; no shipped path passes it. */
  staleResumeMs?: number;
  /**
   * Fetch the newest {@link EAGER_BODIES_MAX} bodies in the background so a recent letter opens at once; the older
   * tail stays fetch-on-open. The shell's sync scheduler calls {@link OhmailEngine.prefetchRecentBodies} after a
   * settled drain, never the engine itself. Opt-in: an embedder that did not ask gets a no-op.
   */
  eagerBodies?: boolean;
  now?: () => Date;
  uuid?: () => string;
  /**
   * Test override for the replay and live mutation deadlines.
   */
  outboxReplayDeadlineMs?: number;
  /** Override {@link OUTBOX_HOLD_CEILING_MS}: a test seam like the one above, a positive number, never below it. */
  outboxHoldCeilingMs?: number;
  /** Override {@link DRAIN_REQUEST_CEILING_MS}: a test seam, a positive number only. */
  drainRequestCeilingMs?: number;
  /**
   * Who replays the outbox. `true`, the default: the engine's own drives replay restored and unowned entries before
   * each drain, the only retry a fire-and-forget verb gets. `false`, the phone: every entry waits for the host's
   * `flushPending`, because that host tells the person every result and a drive would settle them silently.
   * Overlays are restored either way.
   */
  outboxAutoReplay?: boolean;
  /** Keep a terminal refusal on its letter when the calling surface offers item-local recovery. */
  retainRefusedLetterChanges?: boolean;
  /**
   * Set where only the transport stands between this page and its server (a page opened from a desktop host): a
   * `network` or `timeout` refusal is then bounded by {@link OUTBOX_UNREACHABLE_CEILING_MS}, as `offline_read_only`
   * always is. Absent, a laptop off the network keeps its verbs queued at any age.
   */
  outboxTransportIsUnreachable?: boolean;
  /**
   * A server without the withdraw route answered a Cancel (`send_withdraw_unsupported`). Called once per key so a
   * host can log it; carries no content.
   */
  onWithdrawUnsupported?: () => void;
  /**
   * What an embedded picture is drawn from ({@link OhmailEngine.inlineImagesOf}). `"object"`: the part's object
   * URL, for a browser frame that admits `blob:`. `"data"`, the default: a `data:` URI, for the phone's WebView,
   * which cannot read a URL minted outside it. Said by the door, never detected: tests and live runtimes answer
   * `createObjectURL` differently.
   */
  inlineImageUrls?: "object" | "data";
}

/**
 * How long the boot replay waits for one restored verb before it drains anyway. The replay holds the single-flight,
 * so an unbounded wait on a half-open socket would stop all mail. Only the wait ends: the dispatch keeps its entry
 * and settles, re-queues or leaves it for the next boot.
 */
export const OUTBOX_REPLAY_DEADLINE_MS = 10_000;

/** Give a live mutation time for the server to confirm an accepted but slow write. */
export const OUTBOX_MUTATE_DEADLINE_MS = 45_000;

/**
 * How long one write may hold the outbox, from its request's start. Past its first deadline a dispatch is the order
 * barrier ({@link OhmailEngine.outboxHold}), and on a connection that died silently it would stand until a reload.
 * Past this the attempt ends as a retryable `timeout`, its request is aborted, and it goes back first in line under
 * its own key. The server's own limit is 60 s, so nothing is still being worked on, and a `timeout` spends none of
 * the give-up ceiling.
 *
 * A send only loses its barrier here, not its request: uploading its files can outlast this on a slow line, and a
 * cut request may still deliver while the replay sends again. The send's own request stays the one owner of its
 * entry until it settles.
 */
export const OUTBOX_HOLD_CEILING_MS = 75_000;

/**
 * How old a hung write must be before a person's Try again may end its wait: the server's own limit, from the
 * request's start. Before that the server may still be working on it, and a newer change sent beside it could land
 * first and be overwritten.
 */
export const OUTBOX_TRY_AGAIN_ENDS_HOLD_MS = 60_000;

/**
 * No drain page is awaited past this, whatever the door: the drive holds the single-flight while it waits. The
 * doors bound their own reads (`SYNC_ANSWER_TIMEOUT_MS`, `SYNC_BODY_TIMEOUT_MS`, the desktop bridge's deadline);
 * this stands above them for one that does not. It stops waiting, it cannot abort.
 */
export const DRAIN_REQUEST_CEILING_MS = 120_000;

/** What a request past one of the two ceilings above ends as: retryable, and never the server's word. */
function noAnswerWithin(ms: number): MutationRejectedError {
  return new MutationRejectedError(`no answer within ${ms} ms`, { code: "timeout", retryable: true });
}

/** A write's own controller where the platform has one; without it the write goes out unsignalled. */
function abortControllerOrNull(): AbortController | null {
  const Ctor = (globalThis as { AbortController?: typeof AbortController }).AbortController;
  return Ctor ? new Ctor() : null;
}

/**
 * How long without a search before the first key of the next one warms the way again. Under Node's 4 s keep-alive,
 * so an open connection is never warmed twice.
 */
export const SEARCH_WARM_IDLE_MS = 3_500;

/**
 * Refusals that say "not yet" and spend none of the give-up ceiling. Counting them would abandon a send whose SMTP
 * submission may still be running: the composer would unlock and the next press would mint a fresh key, which is a
 * second delivery. `send_unverified` and `send_failed` are absent on purpose: they are not retryable.
 */
const MODELLED_WAIT_CODES = new Set([
  // The gated send's own vocabulary: the server HAS the reservation and an attempt is live or was
  // left live by a crashed invocation.
  "send_queued",
  "send_in_flight",
  // The first attempt is still `pending` and the server cannot say how it ended. Counted, the send would be given
  // up after about 255 seconds, before the server's own recovery runs (`SEND_STALE_AFTER_MS`, ten minutes), and a
  // first attempt that then failed would lose the letter.
  "duplicate_send",
  // The desktop engine's answers that judged no write: offline (`cloud-auth.ts#offlineResponse`, 503, no
  // `Retry-After`) and no session (`409 not_signed_in`). Counting them would give up a person's work for an outage
  // or a sign-out.
  ...UNJUDGED_WRITE_CODES,
  // "This app is too old for this server" and "the server is being updated": answers about the app
  // and the server, never about the verb. It waits for the update, however long that takes.
  ...UPDATE_ANSWER_CODES,
  // The response to an unreadable answer on a 2xx (`readJsonOrAmbiguous`): the server acted and
  // we cannot read what it said. Ambiguity is not evidence that the verb is bad.
  "unreadable_response",
]);

/**
 * How many failures the server may answer before a verb is given up and shown to the person
 * ({@link OUTBOX_ABANDONED_TYPE}). Without a ceiling a request the server refuses the same way for ever would loop
 * in the background and tell nobody. Only an answered failure nobody modelled counts: never `network` or `timeout`
 * (the wire is at fault, not the verb), never a refusal that names its own interval (`db_busy` with `Retry-After`).
 */
export const OUTBOX_MAX_SERVER_FAILURES = 8;

/**
 * How long a verb may wait for a server out of reach before a person is told. `offline_read_only` spends none of
 * the ceiling above, so without this a change could wait for ever unseen. Past a day, from when the verb was made,
 * it moves to the unsaved changes: Try again replays it under its own key, Discard drops it.
 */
export const OUTBOX_UNREACHABLE_CEILING_MS = 24 * 60 * 60 * 1000;

/**
 * The first wait after a failure the server answered, doubling up to {@link OUTBOX_BACKOFF_CAP_MS}. Eight failures
 * are seven waits, about 63 minutes in all, so only a server's own `Retry-After` ever reaches the cap.
 */
export const OUTBOX_BACKOFF_BASE_MS = 30_000;

/** The ceiling on one wait. Beyond an hour the retry is no longer the thing that will fix it. */
export const OUTBOX_BACKOFF_CAP_MS = 3_600_000;

/**
 * How long a request waits for the organizing install before the surface says so. That install applies it on its
 * next pass, normally within a minute and longer while its machine sleeps. The request stays pending: this changes
 * what is said, not what is believed.
 */
export const ORGANIZER_REQUEST_SLOW_MS = 5 * 60_000;

/**
 * The least time between two reads of the waiting list ({@link OhmailEngine.pollWaitingOnOrganizer}). The
 * organizer's answer writes no change, so only polling finds it; the surface sets the pace and this bounds it.
 */
export const ORGANIZER_REQUESTS_REREAD_MS = 30_000;

/**
 * How old an unkeyed create may be and still replay: the server's `idempotencyExpiry`, repeated here because this
 * bundle takes in no server module. Only `rule_create` and a first `draft_save` are judged by it (see the restore
 * loop).
 */
export const OUTBOX_UNKEYED_CREATE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * How long after its press a send that never left its undo window still goes by itself. The tab may have closed
 * inside the window; the next start sends it while the press is this recent, and asks the person when it is older.
 */
export const SEND_ASKS_AFTER_MS = 10 * 60 * 1000;

/**
 * How many backlog pages share one publish while a drain catches up. A publish derives the whole mirror again and
 * renders, which is the main cost of a first import (950 MB page by page against 660 MB). Eight is the largest step
 * that still reads as mail arriving; the settle publishes what is left.
 */
export const BACKLOG_PUBLISH_PAGES = 8;

/**
 * How long a refused snapshot cursor holds off the next re-snapshot, doubling from the first figure to the second;
 * an accepted pull ends it. A door that refuses the cursor its own snapshot issued refuses the next too, and each
 * attempt wipes and fetches the whole window.
 */
export const SNAPSHOT_REFUSAL_HOLD_BASE_MS = 60_000;
export const SNAPSHOT_REFUSAL_HOLD_CAP_MS = 30 * 60_000;

/**
 * How many of the newest letters the eager pass fetches. The first pass costs about one second of work, three on a
 * small machine, once per mailbox and session; later passes cost almost nothing because a `ready` body is never
 * fetched again. That holds only with a windowed {@link EngineOptions.storePolicy}: over a `full` mirror the same
 * pass costs several times more.
 */
export const EAGER_BODIES_MAX = 1000;

/**
 * How many ids one eager step hands over before it looks at its generation again: two server batches. The step is
 * where a navigation can stop the pass, and it keeps the shared four-slot queue free for previews; an opened letter
 * always bypasses the queue.
 */
export const EAGER_BODIES_SLICE = 2 * BODIES_IDS_MAX;

/** Minimal EventSource-shaped surface (an attach point, not a dependency). */
export interface WakeSignalSource {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export {
  abortControllerOrNull, defaultEngineLocks, MODELLED_WAIT_CODES, noAnswerWithin,
};
