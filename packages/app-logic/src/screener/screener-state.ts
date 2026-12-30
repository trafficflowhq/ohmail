"use client";

/**
 * Screener decisions with a real undo window on a real engine. The wire has no inverse for `screener_decide`, so undo is a
 * DELAYED COMMIT: a decision hides the row instantly, the toast carries Undo, and the mutation fires when the window closes;
 * moving to another place sends what is open, and a frame taken down leaves it on disk for the next. On a Cloud account every row is DERIVED from the message mirror
 * (`sender.derived`): `POST /screener/:id` resolves only mail still held in `ohmail/Screener` and now takes `dest` — all five
 * destinations ride the decision; only `mark_seen` is composed on top. Gate-physical vs past the gate (#116): the queue is
 * built from the PROJECTED mirror, so a rep can merely PRESENT at the gate — `commit` re-reads the RAW mirror, and a
 * presented-only rep routes past the gate through the sender sheet's `planScreeningChange`/`dispatchScreeningChange`
 * (`rule_create` + `applyRetro`), awaited so the toast reflects what the server returned.
 */
import type {
  EngineMessage,
  EngineMutation,
  FailedAtGateDTO,
  Folder,
  RuleEntity as RuleDTO,
  ScreenDest,
  ScreenerSenderDTO,
  ScreenerWaitingSenderDTO,
  UnscreenedGroupDTO,
} from "@ohmail/wire";
import { isRelayShare } from "@trafficflow/core/sender-headers";
import { SCREENER_RELEASE_MOVE_MAX } from "@trafficflow/core/rule-order";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  FOLDER_OF_VIEW,
  cardReach,
  inverseMutations,
  inverseOfPress,
  oneRowPerKey,
  outrankCoveringDomains,
  physicalFolderOf,
  pressedAddressWrites,
  pressGained,
  ruleForReleasedSender,
  rulesList,
  unscreenedGroups,
  unscreenedTotalOf,
  unscreenedTotalIsFloor,
  unscreenedStillReading,
  screenerSegments,
  screenerRowsOfStore,
  screenerWaitingNames,
  screenerWaitingOf,
  senderKey,
  pressVerdict,
  PRESS_THREW,
  tallyVerdicts,
  type CardReach,
  type EntityReader,
  type MutationResult,
  type OhmailEngine,
  type PressVerdict,
  type StayVerdict,
  type ScreenerSegments,
  type UnsubscribeClaim,
  type AbandonedMutation,
  domainOfAddress,
  ruleMatchKey,
  unsubscribeClaim,
  unsubscribeLetterOf,
  unsubscribeMayAsk,
  suggestionMark,
} from "@ohmail/client-engine";
import {
  keptStatusOf,
  keptStands,
  type KeptHold,
  type KeptReleaseCollector,
  type KeptReleaseRecord,
} from "./kept-release.js";
import { createGroupUndo, type GroupUndoDeps, type PressObserver } from "./group-undo.js";
import type { RoutingSendResult } from "../press/routing-undo.js";
import { scheduleFirstDerivation } from "../session/first-paint.js";
import type { SuggestionOverlay } from "./suggestion-overlay.js";
/* THE ONE ROLE ANSWER, imported rather than restated. `mail-state.ts` owns the derivation the
   mailbox pane renders its own state line from, and a second rule shaped like it here is how two
   surfaces come to describe one mailbox differently. */
import { readerHolder, type ScreenerRole } from "../mail-state/mail-state.js";
import {
  isNothingOrganizes,
  organizerRefusalOf,
  organizerRefusalSentence,
  type OrganizerRefusal,
} from "../press/organizer-refusal.js";
import { type ScreenerIntent } from "./screener-intents.js";
import { channelLocks } from "./channel-locks.js";
import { newId, openPressJournal, type InheritedRow, type PressJournal } from "./press-journal.js";
import { pressLocks } from "./press-owner.js";
import type { PressRow } from "./screener-presses.js";
import type { DurableWrite } from "../storage/durable.js";
import { scopeSuffix } from "../storage/scope.js";
import { onDurabilityLost, storageHasFailed } from "@ohmail/client-engine/durable";
import { usePinnedScope, type StorageScope } from "../storage/scope.js";
import {
  dispatchScreeningChange,
  holdingRules,
  planScreeningChange,
  releaseRules,
  senderScreening,
} from "../press/sender-screening.js";
import { screeningShown, verdictSentence } from "../press/press-verdict.js";
import { confirmedSyncEngine, mirrorOwnerOf, syncIdentityOf } from "../session/sync-scheduler.js";
import { displayAddress, displayAddressee, displayDomain, displayDomainLabel } from "../text/idn.js";
import type { ToastFn } from "../press/report.js";
import type { UndoToastFn } from "../press/undo-door.js";
import type { ScreenerReleaseWindow } from "../press/release-window.js";
import { LATE_ANSWER_MS, UNDO_MS } from "../press/undo-window.js";
import { browserOffline, queuedSentence } from "../press/queued-sentence.js";
import type { Translator } from "../text/translator.js";
import type { SpamRow } from "./spam-row.js";
import { givenUpRowIds } from "./screener-given-up.js";
import {
  spamLettersMark,
  useImpersonationFiled,
  type ImpersonationFiledNotice,
} from "./impersonation-filed.js";

/**
 * ONE SUBSCRIBER PER ENGINE for the abandoned list ({@link givenUpRowIds}): a module-level closure
 * over the engine alone, so React keeps one subscription across renders and nothing here pins a
 * render's frame (`render-scope-census.test.ts`).
 */
const ABANDONED_SUBSCRIBERS = new WeakMap<OhmailEngine, (cb: () => void) => () => void>();
function abandonedSubscriber(engine: OhmailEngine): (cb: () => void) => () => void {
  let subscribe = ABANDONED_SUBSCRIBERS.get(engine);
  if (subscribe === undefined) {
    subscribe = (cb) => engine.subscribe(cb);
    ABANDONED_SUBSCRIBERS.set(engine, subscribe);
  }
  return subscribe;
}
const NO_ABANDONED: readonly AbandonedMutation[] = [];

export type { ScreenerReleaseWindow };
import { DECISION_QUIET, type DecisionDestination, type DecisionScope } from "./decision.js";

export type { SpamRow };

/**
 * The Screener's words, handed in by the mount: the four catalogue readers it speaks through, the five pile names
 * and the place labels as the catalogue has them, the locale its stamps are written in, and the zone they are read in.
 */
export interface ScreenerText {
  screener: Translator;
  screening: Translator;
  ohbox: Translator;
  session: Translator;
  piles: Record<DecisionDestination, string>;
  places: Readonly<Record<string, string>>;
  locale: string;
  zone: () => string;
}

/** The outcome from the confirmed account's presentation, or null if that account no longer holds. */
export type DecisionVerdict = (
  engine: OhmailEngine,
  decision: ScreenerIntent,
  retro: boolean,
) => StayVerdict | null;

export interface ConfirmedBulkDecision {
  readonly scope: DecisionScope;
  readonly dest: DecisionDestination;
  readonly ids: readonly string[];
  readonly unsubscribeIds: readonly string[];
  /** Their letters are marked read too. */
  readonly read?: boolean | undefined;
}
export type ConfirmedSenders = ReadonlyMap<string, ConfirmedBulkDecision>;

export interface DecideOptions {
  alwaysFrom?: string;
  read: boolean;
  scope: DecisionScope;
  quiet?: boolean;
  confirmedIds?: readonly string[];
  unsubscribeIds?: readonly string[];
  /** Name the pending decision when the reader still shows the letter in its current folder. */
  reportPending?: boolean;
  /** The reader offers its short routing report and keeps one-click requests inside its Undo window. */
  quick?: { sentence: string; withUnsubscribe: string; advance?(): void; restore?(): void };
  /**
   * One of several ticked senders. Its one-click requests wait for Undo to end, and a decision that cannot be kept
   * for the Undo window is not made: `unsaved` hears of it in place of the send at once.
   */
  picked?: { unsaved(): void };
  /**
   * Whether the rule the decide promotes also reaches the mail already filed — the sender sheet's
   * second answer. Absent, the decide carries none, as every press from the list always has.
   */
  applyRetro?: boolean;
  /** A sheet press's letter outside the decide's bag: moved once the decision stands. */
  seedMove?: Extract<EngineMutation, { kind: "move" }>;
}

/**
 * Why a held message's body is never going to arrive. `ScreenerHeldMail.bodyState` says what the
 * text IS; it cannot say whether a `snippet` is in flight or will never be fetched — that is a
 * fact about the MESSAGE, held by `OhmailEngine.hydrateBody`. One reason is left: `absent`, the
 * id is not in the mirror (fixture held ids, or a drained or evicted row). It was rendered as
 * "Loading the full message…" with no end, claiming a request the engine had decided never to
 * make. The second reason was sensitive mail, and body withholding was withdrawn — a held
 * sensitive message is fetched and shown like any other.
 */
export type HeldBodyStall = "absent";

interface PendingEntry {
  alwaysFrom?: string;
  sender: ScreenerSenderDTO;
  dest: DecisionDestination;
  read: boolean;
  scope: DecisionScope;
  /**
   * This decision raises no sentence of its own — it is one step of a BULK, which speaks once for
   * the whole run.
   *
   * Carried on the entry rather than re-derived at commit time because the commit fires up to
   * `COMMIT_MS` after the press and `s.bulkBusy` is long cleared by then: "was this part of a bulk"
   * is a fact about the decision, so it travels with it. Read by `refuse` for exactly the reason
   * `decide` reads `opts.quiet` — one refusal must not overwrite the summary of a run that mostly
   * worked.
   */
  quiet: boolean;
  confirmedIds?: readonly string[];
  inboxIds?: string[];
  /** The sheet's past-mail answer, when the press came from the sheet — {@link DecideOptions}. */
  applyRetro?: boolean;
  /** The sheet's letter outside the bag — {@link DecideOptions}. */
  seedMove?: Extract<EngineMutation, { kind: "move" }>;
  /** Confirmed requests that wait for Undo to end live only for this open window. Replay can only file mail. */
  deferredUnsubscribeIds?: readonly string[];
  /** The record on disk this decision stands in, and the key the engine sends it under. */
  press: string;
  key: string;
  /** It is the whole of its press. */
  alone?: true;
  /** The Undo capsule this decision is offered under, shared by a bulk's rows (`commit` ends it). */
  offer?: AbortController;
  /**
   * WHEN THE READER PRESSED — the same stamp the durable intent carries.
   *
   * On the entry rather than re-read at commit time for the reason `quiet` is: the commit fires
   * up to `COMMIT_MS` later, and this has to be the moment of the DECISION so the journal's copy
   * and the in-memory copy are the same record rather than two clocks that agree by luck.
   */
  at: number;
  commitTimer?: ReturnType<typeof setTimeout>;
  outTimer?: ReturnType<typeof setTimeout>;
}

/**
 * OHBOX MAIL FROM SENDERS NOBODY EVER DECIDED ABOUT — the header's screening row.
 *
 * `null` when there is nothing to offer, and that covers two cases on purpose: no such mail, and a
 * door that cannot say (a reader's mailbox answers no groups; an older server has no route). Both
 * render as no row, which is the same sentence; "you have none" is a claim this never makes.
 */
export interface UnscreenedOffer {
  /** Messages the shown groups hold — the number the row states. */
  total: number;
  /** `total` is a floor: the server's walk stopped at its bound. */
  atLeast: boolean;
  /** One per sender, largest first: who wrote and how much of their mail is sitting there. */
  groups: UnscreenedGroupDTO[];
  /** A press is in flight; a second one is refused rather than queued. */
  screening: boolean;
  /** Screen every group shown, or just the named senders. Re-reads and says what it moved. */
  screen: (addresses?: readonly string[]) => void;
}

/** The queue past the page the mirror holds — see {@link ScreenerState.waitingMore}. */
export interface WaitingMore {
  /** Is there a page after the rows on screen? */
  available: boolean;
  loading: boolean;
  /** The last page asked for did not arrive; `load` asks again. */
  failed: boolean;
  load: () => void;
}

export interface ScreenerState {
  readonly accountScope?: StorageScope;
  /** Waiting rows to render (rows mid-exit carry `pendingOut`). */
  waiting: ScreenerSenderDTO[];
  /** Waiting minus everything decided — rail badge, doorbell, meta. */
  waitingCount: number;
  /** Senders decided in this session, including those whose Undo window is still open. */
  decidedThisSession?: number;
  /**
   * WHOSE COUNT `waitingCount` IS. `store`: the store's own queue, exact whatever the mirror
   * holds. `device`: this device's derivation over its windowed mirror, because the store has not
   * answered yet. `local`: a client whose mirror is the whole mailbox (the demo), with no store.
   */
  waitingSource: "store" | "device" | "local";
  /**
   * Is the store's queue page in the mirror? With {@link waitingSource} `store` the Waiting list
   * speaks from the store's facts (`waitingSurfaceInput`). Absent reads as no.
   */
  queueAnswered?: boolean;
  /**
   * Does the store's queue page say this door's copy is still taking in the account (`copyBehind`)?
   * The Screened out and Spam counts are this copy's, so they wait for it. Absent reads as no.
   */
  copyBehind?: boolean;
  /** The store's queue past its first page, a page per press. */
  waitingMore: WaitingMore;
  /** Ask the store for the queue's first page again — the Screener calls it when it opens. */
  rereadWaiting: () => void;
  /**
   * Has the queue's FIRST derivation run? The cold pass can wait for idle, and on a door
   * that reads the queue from the store the flag also waits for the store's
   * first answer (or a kept page) is in; true for ever after. While false the three segments are WITHHELD
   * (empty by fiat, not by derivation), so an empty-state sentence gated on this cannot call
   * an unknown queue empty, and the suggestion engine classifies the settle's delivery as the
   * activation set rather than a sender gain (`screener-suggest.ts#forSenders`).
   */
  queueSettled: boolean;
  /**
   * Has the store spoken for the queue (an answer, a refusal or a kept page; true where there is
   * no store queue)? The Ohbox holds back gate mail the store has not ruled on until then, so its
   * count waits on this, not on the idle deferral.
   */
  storeSettled: boolean;
  /**
   * How many of those rows actually carry a suggestion. Never assume this
   * tracks `waitingCount`: `selectors.ts` mints `ai: null` for every derived
   * row (`/sync` carries no suggestion; no classifier runs client-side), so
   * on a live account this is 0 until `shell/screener-suggest.ts` buys one
   * and lands it in the `suggestions` overlay — before that surface existed
   * "Apply all" had nothing to apply. It exists so the surface can decline
   * to offer "Apply all suggestions" over an empty set.
   */
  /**
   * THE LETTERS OHMAIL FILED TO SPAM FOR CLAIMING A COMPANY, newer than this device's mark — the
   * waiting header's one line (`impersonation-filed.ts`). `null` with none to say; absent reads as none.
   */
  impersonationFiled?: ImpersonationFiledNotice | null;
  /** The mirror's Spam shelf can say its origin where the service confirmed this filing. */
  wasAutoFiledSpam?: (messageId: string) => boolean;
  /**
   * The screening offer, or `null`. Read off the mirror: the fact
   * that decides this set is what the ARRIVAL GATE would answer, and `/sync` does not carry it, so
   * a derivation here would put one number on screen and move another.
   */
  unscreened: UnscreenedOffer | null;
  /**
   * HELD LETTERS THEIR PROVIDER FAILED THAT NO WAITING ROW DECIDES (`failedAtGateOf`): one claiming
   * the account's own address, a contact's, a decided sender's. Not counted; each is decided alone.
   * Absent reads as none.
   */
  failedAtGate?: FailedAtGateDTO[];
  /** One such letter out of the gate: `spam` ("Not from …") or `ohbox` ("It's from …"); no rule, no decision. */
  fileFailed: (id: string, to: "spam" | "ohbox") => void;
  suggestedCount: number;
  /**
   * The distinct piles those rows would be filed into, in {@link APPLY_PILE_ORDER}.
   *
   * The apply control's label is built from this and from {@link suggestedCount} together: a
   * button that says only how MANY is a bulk action whose consequence is invisible until it has
   * happened. Never contains `screener` — the one answer the bulk refuses to act on — because it
   * is derived from the same rows the count is.
   */
  suggestedDests: DecisionDestination[];
  /**
   * The waiting senders with no suggestion yet, in the queue's own order — the batch a
   * purchase would be composed from.
   *
   * Lower-cased addresses, because that is the key the endpoint normalises to, and DERIVED
   * rows only: a fixture sender does not exist on the server and would come back `not_held`,
   * padding a batch the user was charged nothing for but had counted.
   */
  unsuggestedSenders: string[];
  /**
   * The waiting senders that already have a suggestion, in the queue's own
   * order — the batch a re-ask would be composed from, and the count the
   * resting state states. The complement of {@link unsuggestedSenders}
   * within the set the server can speak for, never within the whole queue
   * (see the derivation for why the eligibility filters are repeated).
   * It exists because a fully answered Screener used to render no AI
   * surface at all — "nothing left to buy" and "this feature is not here"
   * looked identical.
   */
  suggestedSenders: string[];
  /**
   * How far a bulk is through its own queue — `null` unless one is running.
   * `applyAll`/`markAllSpam` decide a few rows per `BULK_STEP_MS` step, and the summary toast
   * does not arrive until the last step — a person could not tell a stagger from a stall. `done` counts rows whose
   * `decide` actually ran, not scheduled timers (scheduling would report 40/40 in the first
   * frame); `total` is the set the press acted on, read from the same array `bulk` filters, so
   * the denominator never names rows the run will not touch. Cleared on the timer that raises
   * the summary toast.
   */
  applying: { done: number; total: number } | null;
  /** Destinations already chosen in this window, while the decision can still be undone. */
  pendingCounts?: Readonly<Record<DecisionDestination, number>>;
  screenedOut: ScreenerSenderDTO[];
  spam: SpamRow[];
  isExiting: (id: string) => boolean;
  leavingOf?: (id: string) => "rail" | "fade" | undefined;
  /**
   * Is this held message's body stalled for good, and why? Null while it may still arrive.
   * See {@link HeldBodyStall} — the preview renders a spinner ONLY on a null answer.
   */
  bodyStall: (messageId: string) => HeldBodyStall | null;
  decide: (sender: ScreenerSenderDTO, dest: DecisionDestination, opts: DecideOptions) => void;
  /**
   * What a card press files beyond its own letters, before it is made: at domain scope every other
   * waiting sender at that domain and how many of their letters move. The press moves that set.
   */
  reachOf: (sender: ScreenerSenderDTO, scope: DecisionScope) => CardReach;
  /** The number of undecided senders at this domain if the waiting queue is fully known. */
  domainWaitingCount?: (sender: ScreenerSenderDTO) => number | null;
  /** The mirror confirms every shown letter's sender. */
  senderConfirmed?: (sender: ScreenerSenderDTO) => boolean;
  /**
   * What a Screen out or Spam press on this sender says about the one-click unsubscribe BEFORE it is
   * made (`unsubscribeClaim`), over the held letters the scope moves. `none` where nothing is sent.
   */
  unsubClaimOf: (sender: ScreenerSenderDTO, scope: DecisionScope) => UnsubscribeClaim;
  bulkUnsubscribeIds?: (sender: ScreenerSenderDTO, scope: DecisionScope, ids: readonly string[]) => string[];
  /** `picked`: the confirmed senders are the ticked ones. All of it stays under one Undo, requests included. */
  applyAll: (
    scopeOf: (s: ScreenerSenderDTO) => DecisionScope,
    confirmed?: ConfirmedSenders,
    picked?: boolean,
  ) => void;
  /** `only` limits it to the senders a question named; absent, every undecided row. */
  markAllSpam: (
    scopeOf: (s: ScreenerSenderDTO) => DecisionScope,
    only?: (s: ScreenerSenderDTO) => boolean,
    confirmed?: ConfirmedSenders,
  ) => void;
  /** How many senders {@link markAllSpam} moves: the loaded undecided rows, never the store total. */
  spamAllCount: number;
  /**
   * The release family, each with an OPTIONAL collector: a press over several ticked senders hands
   * one in, and the paths below then give their real result to it — a {@link KeptReleaseRecord} —
   * instead of publishing their own sentence. Absent, every one of them behaves exactly as before.
   */
  allowScreened: (
    sender: ScreenerSenderDTO,
    dest: Exclude<DecisionDestination, "screened">,
    collect?: KeptReleaseCollector,
  ) => void;
  /** Clear this sender's screening decision and put its recent letters back under Waiting. */
  askAgain: (sender: ScreenerSenderDTO, segment: "screened" | "spam", collect?: KeptReleaseCollector) => void;
  notSpamToWaiting: (row: SpamRow, collect?: KeptReleaseCollector) => void;
  notSpamToOhbox: (row: SpamRow, collect?: KeptReleaseCollector) => void;
  /** Move a Spam sender directly to another place and learn that choice. */
  notSpamToPlace: (
    row: SpamRow,
    dest: Exclude<DecisionDestination, "spam">,
    collect?: KeptReleaseCollector,
  ) => void;
  /**
   * ONE PRESS OVER THE TICKED SENDERS of a kept pile — Screened out or Spam. Every selected sender
   * gets the correction the panel's own verbs would give it, and the whole press raises ONE report
   * and ONE Undo that takes back everything that press did and nothing else: each sender's hold is
   * cancelled by its own kind, its standing inverses are sent, and a part the wire refused is
   * counted, never guessed at. With one sender after the dedupe this is today's path unchanged.
   */
  correctKept: (
    segment: "screened" | "spam",
    rows: readonly (ScreenerSenderDTO | SpamRow)[],
    dest: Exclude<DecisionDestination, "screened" | "spam"> | "askAgain",
  ) => void;
  deleteSpam: (row: SpamRow) => void;
  /**
   * This row's decision was refused, and it is back in the queue because of that. `commit` used to
   * fire-and-forget: a refusal (the server's 404 for a row no longer held — reachable whenever this mirror
   * is a poll behind another writer) rolled the overlay back and said nothing; the row reappeared
   * indistinguishable from a decision never made (`test/screener-decision-holds.test.ts` reproduces it).
   * So a refusal is a STATE, not an absence: the row returns carrying it, it survives the toast, and is
   * cleared when the row is decided again. The release verbs (`allowScreened`, both `notSpam` halves)
   * carried the identical defect with no undo window; they report through the same mark, keyed so a
   * PARTIAL release still marks the row that comes back (`refusalKeys`). A decision the outbox gave
   * up on after it was queued carries the same mark while its record stands (`screener-given-up.ts`).
   */
  refused: (id: string) => boolean;
  /** Commit individual decisions and, when settling the frame, whole staged batches. */
  flush: (options?: { individualOnly: boolean }) => void;
  /**
   * What this install may do with a decision — three-way, not a boolean. `organizer`: every verb works as always.
   * `pending`: a reader whose organizer can take a decision — the press is real, the mail does not move here, the
   * sender leaves the queue and appears under {@link pending}. `blocked`: a reader with nowhere to send a decision.
   * Measured on 0.13.7 standalone: the bar drew, `o` toasted "filed", the count dropped — while the server was
   * unchanged; 45 s later the sender was back, tagged "Not saved", no sentence why. So the refusal is BEFORE the
   * press, at the funnel every decision converges on: the view withholds bar and keys, and every other entry (a missed
   * key, a row menu, bulk, boot replay) meets the same wall. `pending` passes through on purpose. Derived from {@link
   * readerStandDown} in `mail-state.ts` — never a second rule shaped like it.
   */
  role: ScreenerRole;
  /**
   * Senders decided here that the organizer has not carried out yet — empty
   * in every other mode. They are out of {@link waiting} and not finished, a
   * third state that must not collapse into either neighbour: left in the
   * queue they would be asked twice; dropped silently a press looks like
   * nothing happened. The mail is still in the Screener folder on the
   * server, truthfully, until the organizer's pass moves it. Two sources
   * merged on the address: this session's presses, and previous sessions'
   * that the server still reports outstanding — without the second a reload would re-ask every decided sender.
   */
  pending: PendingDecision[];
  /**
   * THE SAME DECISIONS AS ROWS, paired with the sender each is about — empty in every other
   * mode.
   *
   * {@link pending} is the record and this is what a list can draw: the senders are still in
   * the mirror, because the mail has not moved, so these are the rows the queue would have
   * shown with the decision attached. A surface that rebuilt them from {@link pending} alone
   * would have an address and nothing else.
   */
  decided: Array<{ sender: ScreenerSenderDTO; decision: PendingDecision }>;
  /**
   * SENDERS THE ORGANIZER REFUSED, still IN {@link waiting} — the reason, paired with the row.
   *
   * They are deliberately not excluded and deliberately not under the heading: the organizer
   * answered no, so the question is open and belongs in front of the person again. This exists so
   * the row can say what happened rather than reappearing as though nothing did.
   */
  notApplied: Array<{ sender: ScreenerSenderDTO; decision: PendingDecision }>;
}

/**
 * ONE SENDER DECIDED ON A MAILBOX THIS INSTALL DOES NOT ORGANIZE.
 *
 * `state` and `reason` are OPTIONAL and are read structurally rather than switched on, so an
 * organizer that starts answering with an outcome this build has never heard of renders the
 * generic sentence instead of a raw token or a crash. What this build knows is that a `refused`
 * state means the decision was not carried out; anything else it has not been told about is
 * still waiting, which is the safe reading — a decision reported as refused that in fact landed
 * would be the worse of the two errors.
 */
export interface PendingDecision {
  /** The address (sender scope) or the domain (domain scope) the decision covers, lower-cased. */
  subject: string;
  scope: "sender" | "domain";
  decidedAt: string;
  /** The organizer's name, for the sentence. `null` where this build has none. */
  holder: string | null;
  /**
   * Where the decision stands — and the third value changes what the queue
   * does. `pending` and `sent` are the same to this surface: the organizer
   * has it, the sender is out of the queue and under the heading. `refused`
   * is the opposite — the organizer answered no — so the sender comes BACK:
   * the question is open again and only the person can answer it. A carried
   * out or expired decision is not reported at all. Read structurally: a
   * state this build has never heard of is treated as outstanding — the
   * safe reading, since "refused" for a landed decision re-asks an answered question.
   */
  state?: string;
  /**
   * WHY IT WAS NOT CARRIED OUT, in the organizer's own word — `null` outside `refused`, and also
   * `null` for a refusal it declined to explain.
   *
   * A closed vocabulary on the wire, and deliberately NOT a union here: the organizer's set can
   * grow without a client release, and this build must render a word it has never seen as a
   * refusal with no reason rather than as a raw token or a missing key.
   */
  refusedReason?: string | null;
}

/** The decisions of one press leave together, this far apart at most. */
const ONE_PRESS_MS = 1_000;

/** The sentences that report a decision done: said only while the answer is prompt ({@link LATE_ANSWER_MS}). */
const DONE_KEYS: ReadonlySet<string> = new Set([
  "toastRuled",
  "toastRetargeted",
  "toastAlreadyRuled",
  "toastAlreadyRuledRetro",
  "toastClaimed",
  "toastClaimedRetro",
  "toastRuledFuture",
  "toastRuledMoved",
  "toastMoved",
  "toastShare",
]);

const OUT_MS = 330;
/* How long "Undo" is true is `UNDO_MS` (app-logic's `press/undo-window.ts`, which says why the two numbers agree). */
export { UNDO_MS };
const COMMIT_GRACE_MS = 400;
/**
 * Exported so the suite reads the REAL number. `test/screener-cloud.test.ts` carried
 * `const COMMIT_MS = 6200` — a hand-copied duplicate of a value it does not own, which would
 * have gone green against a shipped 8400 for exactly as long as nobody re-ran it.
 */
export const COMMIT_MS = UNDO_MS + COMMIT_GRACE_MS;

/** A document share sent through a service: decided for its one letter, and nobody is asked to unsubscribe. */
export function relaysShare(sender: ScreenerSenderDTO): boolean {
  const letter = sender.held.find((m) => m.id === sender.id);
  return (
    !!sender.share || isRelayShare(sender.from.address, sender.from.name, letter?.subject, letter?.snippet)
  );
}

function decisionTarget(sender: ScreenerSenderDTO, opts: DecideOptions) {
  const id = sender.id;
  const relay = relaysShare(sender);
  if (relay) {
    sender = { ...sender, held: sender.held.filter((m) => m.id === id) };
    opts = {
      ...opts,
      scope: "sender",
      applyRetro: false,
      unsubscribeIds: [],
      seedMove: undefined,
      confirmedIds: opts.confirmedIds?.filter((key) => key === id),
    };
  }
  return { sender, opts, relay };
}

function decisionIds(
  sender: ScreenerSenderDTO,
  dest: DecisionDestination,
  opts: DecideOptions,
  held: () => string[],
) {
  if (opts.confirmedIds) return opts.confirmedIds;
  return dest === "spam" && sender.derived && opts.applyRetro === undefined && opts.seedMove === undefined
    ? [...new Set(held())]
    : undefined;
}

function offerDecisionUndo(
  entry: PendingEntry,
  message: string,
  action: string,
  toast: UndoToastFn,
  onAction: () => void,
) {
  const offer = new AbortController();
  entry.offer = offer;
  toast(message, {
    action,
    duration: UNDO_MS,
    undo: true,
    onAction,
    /* THE DECISION IS CUT WHERE IT STANDS, and the offer ends with it — the bulk ones below do the
       same — so the door cannot run this undo a second time and call an undone decision expired. */
    atOnce: () => {
      if (offer.signal.aborted) return;
      offer.abort();
      onAction();
    },
    signal: offer.signal,
  });
}

const BULK_STEP_MS = 240;
/** The most steps a bulk decides in, one render each. */
const BULK_STEPS = 12;
/** Decisions a bulk commits in one step. */
const BULK_CHUNK = 20;
/** The whole run stays reversible while its rows leave in steps. */
function bulkSteps(rows: number, atOnce: boolean) {
  const per = Math.max(1, Math.ceil(rows / BULK_STEPS));
  const steps = atOnce ? 1 : Math.ceil(rows / per);
  return { per, steps, finishAfter: atOnce ? 0 : (steps - 1) * BULK_STEP_MS + 160 };
}
/** `PATCH /messages` takes at most 200 ids (413 above it) — `routes/messages.ts:52`. */
const MARK_SEEN_MAX = 200;

/**
 * The piles the apply control may name, in the order it names them — the
 * five `applyAll` can actually file into, no more: a plain `screener` is the
 * model declining to place a sender, the one answer a bulk may not act on. A
 * sixth member would put a pile in the label the press does not deliver
 * (the "Apply all (83)" lie one control over); an omitted one produced the
 * "it stopped at the spam" report. Ohbox first, then the two automated
 * piles, the demotion, the judgement — least to most consequential.
 */
export const APPLY_PILE_ORDER: readonly DecisionDestination[] = [
  "ohbox",
  "reads",
  "receipts",
  "screened",
  "spam",
];

/**
 * DOES THIS ROW CARRY A REAL SUGGESTION — the one selector behind every count that claims one.
 * A hold (`dest: "screener"`, the model declining to place the sender) and a `noAnswer` (the run
 * could not answer) are both "no suggestion". What can be accepted is {@link acceptDestOf}, which adds
 * the held answer of Spam: the filter chips' "none" group, the apply button's count, the accept
 * affordance and the suggest control's resting sentence ALL read that one — a live account's screen
 * once said "all 19 have a suggestion" over chips reading "No suggestion 17" because two spellings drifted.
 */
export function hasRealSuggestion(x: ScreenerSenderDTO): boolean {
  return x.ai != null && x.ai.noAnswer == null && x.ai.dest !== "screener";
}

/** The model answered Spam and the sender's facts held it for a person's word. */
const isHeldSpam = (x: ScreenerSenderDTO): boolean =>
  x.ai?.noAnswer == null && x.ai?.dest === "screener" && x.ai.modelSpam === true;

/**
 * WHERE ACCEPTING THIS ROW SENDS IT, alone or in "Apply all"; null where there is nothing to accept. A suggestion goes
 * where it says. An answer of Spam that was only held for a person's word goes to Spam: the press is that word. Any other
 * hold, and a row without an answer, has nothing to accept.
 */
export function acceptDestOf(x: ScreenerSenderDTO): DecisionDestination | null {
  if (hasRealSuggestion(x)) return x.ai!.dest as DecisionDestination;
  return isHeldSpam(x) ? "spam" : null;
}

/**
 * Join one bought suggestion onto a row.
 *
 * A fixture row (`derived !== true`) carries the demo's own `ai` and is never touched. On a
 * DERIVED row the session's overlay WINS over the mirror-filled `ai` the selector now serves
 * (`/sync` carries the narrow verdict since 2026-09-18): a "Suggest again" answers into the
 * overlay the moment the response lands, and the mirror's previous row would otherwise mask
 * that fresher answer until the next delta. A row with no match is returned UNCHANGED rather
 * than rebuilt, so the identity every `useMemo` downstream compares stays stable.
 */
export function joinSuggestion(
  x: ScreenerSenderDTO,
  overlay: SuggestionOverlay | undefined,
): ScreenerSenderDTO {
  if (!overlay || x.derived !== true) return x;
  const entry = overlay.get(senderKey(x.from.address));
  if (!entry) return x;
  /* THE NEWER ANSWER WINS, on one clock: the overlay entry names the mirror suggestion it landed
     over, so another one on the mirror now is a purchase made since, anywhere (a re-ask on another
     device, the worker), or a later check of the same purchase, carried by `/sync`. Where both say the
     same the overlay stays, for the mirror carries no sentence. Unnamed, the overlay wins as before. */
  const { over, ...found } = entry;
  const mark = suggestionMark(x.ai);
  if (mark !== null && over !== undefined && mark !== over && mark !== suggestionMark(found)) return x;
  // A refused act is the MIRROR's fact (its write and its clear ride the delta); the overlay
  // carries advice, never that, so it is kept from the row the mirror served.
  return { ...x, ai: x.ai?.actRefused ? { ...found, actRefused: true } : found };
}

/**
 * The queue BEFORE its first derivation — withheld, not derived-empty. One frozen instance so
 * the memos downstream see a stable identity across the pre-settle renders.
 */
const UNDERIVED_SEGMENTS: ScreenerSegments = Object.freeze({
  waiting: [],
  screenedOut: [],
  spam: [],
  source: "mirror",
  waitingTotal: 0,
  waitingCursor: null,
  failedAtGate: [],
});

/** The walk past the first page: `cursor` undefined = not started, null = the queue ended. */
interface Onward {
  ask: number;
  rows: ScreenerWaitingSenderDTO[];
  cursor: string | null | undefined;
  loading: boolean;
  failed: boolean;
}
const ONWARD_NONE: Onward = Object.freeze({
  ask: -2,
  rows: [],
  cursor: undefined,
  loading: false,
  failed: false,
});
/** How many pages one press may walk past before it stops and offers the next press. */
const ONWARD_HOPS = 8;

/** A release that points the sender's rule somewhere; Back to Waiting only deletes it. */
const writesTheRule = (ms: readonly EngineMutation[]): boolean =>
  ms.some((m) => m.kind === "rule_update" || m.kind === "rule_create");

const releaseMove = (messageId: string, folder: Folder, ruled: boolean): EngineMutation => ({
  kind: "move",
  messageId,
  folder,
  ...(ruled ? { pressRule: true as const } : {}),
});

/**
 * THE RULE'S WAY BACK read off the pre-press state, for the press that is about to dispatch: every
 * rule the press rewrites restored to where it stood. Read BEFORE the press dispatches and kept
 * whole beside it: the view is live, and an answer arrives after the overlay has already filed the
 * mail. For a rule held at the gate the letters ride inside the restoration's release — that is
 * the one copy of their way back. The moves' way back is {@link holdMoveInverses}; the two compose
 * into the whole, and the record's `ruleInverses` is this half alone.
 */
function holdRuleInverses(
  pre: EntityReader,
  ruleMutations: EngineMutation[],
  moveIds: string[],
  dest: DecisionDestination | "screener",
): EngineMutation[] {
  const changedRules = new Map<string, Extract<EngineMutation, { kind: "rule_update" | "rule_delete" }>>();
  const priorRules: RuleDTO[] = [];
  for (const mutation of ruleMutations) {
    if (mutation.kind !== "rule_update" && mutation.kind !== "rule_delete") continue;
    const prior = pre.get<RuleDTO>("rule", mutation.ruleId);
    if (!prior) continue;
    changedRules.set(prior.id, mutation);
    priorRules.push(prior);
  }
  return [
    ...oneRowPerKey(priorRules).flatMap((prior): EngineMutation[] => {
      const mutation = changedRules.get(prior.id)!;
      if (mutation.kind === "rule_update" && dest === "screener") {
        return [
          {
            kind: "rule_update",
            ruleId: prior.id,
            destination: prior.destination,
            applyRetro: false,
            keepProvenance: true,
            release: { messageIds: moveIds, from: FOLDER_OF_VIEW.screener, to: prior.destination },
          },
        ];
      }
      if (mutation.kind !== "rule_delete") return inverseMutations(pre, mutation);
      return [
        {
          kind: "rule_create",
          ruleKind: prior.kind as "sender" | "domain",
          match: prior.match,
          destination: prior.destination,
          priority: prior.priority,
          applyRetro: false,
        },
      ];
    }),
    ...ruleMutations
      .filter((mutation) => mutation.kind === "rule_create")
      .flatMap((mutation) => inverseMutations(pre, mutation)),
  ];
}

/**
 * THE MOVES' WAY BACK read off the pre-press state: every move's way home — but for one held at
 * the gate, whose rule write carries the letters itself inside its release.
 */
function holdMoveInverses(
  pre: EntityReader,
  moveIds: string[],
  wanted: Folder,
  ruled: boolean,
  heldRuleWrite: boolean,
): EngineMutation[] {
  return heldRuleWrite
    ? []
    : moveIds.flatMap((messageId) => inverseMutations(pre, releaseMove(messageId, wanted, ruled)));
}

/**
 * A refusal ends a held press: the hold comes back. The cancel runs first and on its own — nested
 * inside an optional call it would be skipped when no group registered this press, and the hold
 * would stand after a refusal — and the group, if one is there, hears whether the cancel took.
 */
function cancelOnRefusal(
  win: ScreenerReleaseWindow,
  address: string,
  pressId: string,
  observer: PressObserver | undefined,
): void {
  const took = win.cancel(address, pressId);
  observer?.cancelled(took);
}

/**
 * THE COLLECTOR OF A PINNED ROW'S PRESS: every record is stamped with the pin it dropped and its
 * place — the thing this press's own Undo restores when the release is refused or waits — and the
 * group's registration hook is forwarded whole, or this path would lose the group's press.
 */
function stampPin(
  collect: KeptReleaseCollector,
  sender: ScreenerSenderDTO,
  at: number,
): KeptReleaseCollector {
  return Object.assign(
    (record: KeptReleaseRecord): void => collect({ ...record, pin: { sender, at } }),
    collect.register === undefined ? {} : { register: collect.register },
  );
}

export function useScreenerState(
  engine: OhmailEngine,
  /** Whose journal and undo channel these are: the mount's storage scope, kept for the life of the mount. */
  scope: StorageScope,
  version: number,
  /** The undo door's toast: the decision's Undo is the offer `z` takes back (`undo-door.ts`). */
  toast: UndoToastFn,
  /** The words it speaks, and the locale and zone it writes stamps in: {@link ScreenerText}. */
  text: ScreenerText,
  /**
   * Suggestions bought THIS SESSION, keyed by sender — `shell/screener-suggest.ts`.
   *
   * OPTIONAL, and absent leaves each row with whatever the mirror said. Since 2026-09-18 the
   * mirror DOES hold a suggestion (the narrow `screener_suggestion` entity, cascade-bound in
   * `mirror-bounds.ts` — the wire ruling reversed the earlier "the engine has no business
   * holding it"), so `screenerSegments` fills a derived row's `ai` itself; this overlay is the
   * fresher layer a purchase's own response lands in, and it wins ({@link joinSuggestion}).
   */
  suggestions?: SuggestionOverlay,
  /**
   * The mirror as it is PRESENTED — `presentationReader(engine.read(), consentPartition(…))`. The queue is
   * built from this and the mutations from the raw mirror; the split is the
   * point. `screenerSegments` groups by `m.folder`, so handed the raw
   * mirror it answers "whose mail is filed in `ohmail/Screener`" — after a
   * backfill that diverges from the queue by an order of magnitude (dormant
   * senders queued beside their History rows; consented senders re-asked;
   * active INBOX strangers in no pile at all). Optional; absent means the
   * raw mirror — the demo and every pre-parameter caller.
   */
  presented?: EntityReader,
  /**
   * Will a screen-out or spam press actually send the one-click unsubscribe? — the account
   * switch (mail 0054) ANDed with "this build has a service that can"
   * (`autoUnsubscribeDiscloses`): the `armed` half of {@link ScreenerState.unsubClaimOf}, which the
   * card, the row menu and the bulk strip say before the press and the toasts repeat with Undo's
   * reach. Nothing here sends or gates on it; the server reads its own row at the seam. Defaults
   * TRUE: the failure to avoid is the silent unsubscribe.
   */
  autoUnsubscribe = true,
  /**
   * WHAT THIS INSTALL MAY DO WITH A DECISION — see {@link ScreenerState.role}.
   *
   * OPTIONAL, and absent means `organizer`, which is what every caller meant before this
   * parameter existed and is the safe default in the only direction that matters here: the
   * dangerous value would refuse decisions on a mailbox this install DOES organize. The one
   * caller that can know (`AppShell`) computes it with `screenerMode` over the same polled rows
   * Settings → Mailboxes reads.
   */
  /** `pressRefusal`: the refusal a press here would meet (`postureRefusal`), walled like `blocked`. */
  role: ScreenerRole & { pressRefusal?: OrganizerRefusal | null } = {
    mode: "organizer",
    name: null,
    reason: null,
    oauthOnly: false,
  },
  /**
   * DECISIONS A PREVIOUS SESSION MADE THAT THE ORGANIZER HAS NOT CARRIED OUT YET.
   *
   * The durable half of {@link ScreenerState.pending}: this session's own presses are recorded
   * here as they happen, and these are the ones the server still reports outstanding. Absent is
   * "none known", which is right for the demo, for an organizer, and for a server that does not
   * report them — in every one of those cases there is nothing to exclude.
   */
  outstanding: readonly PendingDecision[] = [],
  /**
   * THE ACCOUNT'S OWN ADDRESSES — `GET /mailboxes`, the same list `AppShell` hands
   * `consentPartition`, so the queue and the partition cannot disagree about who the reader is.
   *
   * Without it a message from the account's own address sitting physically in `ohmail/Screener`
   * is a waiting row and the reader is asked to screen themselves. ABSENT ⇒ the mirror's own
   * `mailbox` rows, which is the demo and any caller with no facts to pass.
   */
  ownAddresses?: readonly string[],
  /**
   * The pressed rows the LISTS show at a place, read at the call — `screeningShown` over the shell's
   * consent facts. A past-the-gate press counts what it gained with it: read before the dispatch and
   * again at the answer. Absent ⇒ the raw mirror, which is what the demo's lists show.
   */
  shownAt: (subject: readonly EngineMessage[], dest: DecisionDestination) => string[] = (subject, dest) =>
    screeningShown(engine.read(), subject, dest, { consent: null, now: new Date(), ownAddresses: [] }),
  /**
   * Where Allow, Not spam and back to Waiting hold their rule change for the undo window, as Move
   * does. Absent ⇒ the rule is written at the press and no Undo is offered: the demo, and a caller
   * that builds no window.
   */
  releaseWindow?: ScreenerReleaseWindow,
  decisionVerdict?: DecisionVerdict,
  hostMirrorAccount?: string,
  drawKeptFirst = false,
  screenedBy: string | null = role.name,
): ScreenerState {
  const owner = useRef(usePinnedScope(scope));
  // A mailbox or pairing scope partitions local storage. Only a known account can filter synced rows.
  const mirrorAccount = hostMirrorAccount ?? mirrorOwnerOf(engine);
  const activeMirror = useRef<{ engine: OhmailEngine; account: string | null } | null>(null);
  useLayoutEffect(() => {
    activeMirror.current = { engine, account: mirrorAccount };
    return () => {
      activeMirror.current = null;
    };
  }, [engine, mirrorAccount]);
  const t = text.screener;
  /* The five pile names as the catalogue has them, so a toast naming a destination uses the
     word the rail uses. See `decision-copy.ts`. */
  const piles = text.piles;
  // The past-the-gate branch of `commit` speaks the sender-sheet's own sentences (`toastRuled`,
  // `toastRuleFailed`, …), chosen from what the server actually returned — so it reads them from
  // the `screening` namespace, exactly as `AppShell#changeScreening` does.
  const ts = text.screening;
  /* The WHY of a reader's refusal — the shell's shared sentence (`organizer-refusal.ts`). */
  const tWhy = text.ohbox;
  const whyOf = (err: Parameters<typeof organizerRefusalOf>[0]): string | null =>
    organizerRefusalSentence(
      organizerRefusalOf(err, { starting: role.pressRefusal?.kind === "starting" }),
      tWhy,
    );
  /* "No undo — this browser cannot keep one." ONE sentence for the Screener and the delete key,
     so it lives in the namespace the durability notice uses rather than twice in two piles'. */
  const tSession = text.session;
  /* `tick` IS READ, and by one effect only: a press taken over from another tab arrives by a lock, not by a mirror
     change, so on `version` alone it would wait for the next drain. */
  const [tick, bump] = useReducer((c: number) => c + 1, 0);
  /** The presses on disk, this tab's and the others' ({@link openPressJournal}); there from the first paint on. */
  const journal = useRef<PressJournal | null>(null);
  /** Representatives on the pages past the first, which only the store holds — see `dispatchDecision`. */
  const onwardIds = useRef<ReadonlySet<string>>(new Set());
  const store = useRef({
    pending: new Map<string, PendingEntry>(),
    /** Rows of a bulk that have not left the list yet, by {@link senderKey}: whose press holds them. */
    staged: new Map<string, { press: string; id: string }>(),
    /** What stops each bulk that is under way. */
    runs: new Set<() => void>(),
    decidedHere: new Map<string, { sender: string }>(),
    unsubscribesLeft: null as { sentAt: number; dest: DecisionDestination; count: number } | null,
    /** When a decision or an Undo was last pressed here: how many stayed of an earlier press is told no more after it. */
    pressedAt: 0,
    out: new Set<string>(),
    pins: [] as ScreenerSenderDTO[],
    overrides: new Set<string>(),
    /** Spam rows deleted this session, keyed by {@link senderKey} — the identity that survives
     *  a newer arrival re-minting the row; an id-keyed hide came back with the sender's next spam. */
    hidden: new Set<string>(),
    /** See {@link ScreenerState.refused} — rows whose decision the wire would not take. */
    refused: new Set<string>(),
    /**
     * Senders this session decided on a mailbox somebody else organizes,
     * keyed by {@link senderKey} — the ADDRESS, the identity that survives
     * a drain. Keyed on the row id the exclusion lasts eight seconds: the
     * optimistic overlay is dropped when the mutation confirms, the mail
     * has not moved on the server (only the organizer moves mail), and the
     * next projection re-mints the same sender under a NEW representative
     * id. Keyed by address, the sender stays where the press put it.
     */
    queued: new Map<string, PendingDecision>(),
    /**
     * Senders from a page past the first whose decision was sent, keyed by {@link senderKey}. The
     * mirror holds none of their mail, so no overlay hides them: each is held out of the queue and
     * the count until a first page asked after the answer lands (`settledAsk` is the page's ask at
     * the answer; `null` while it is on its way).
     */
    sentOnward: new Map<string, { settledAsk: number | null }>(),
    bulkBusy: false,
    /** See {@link ScreenerState.applying}. Guarded by `bulkBusy`, so only one run ever owns it. */
    applying: null as { done: number; total: number } | null,
    /** The runs over ticked senders that Undo still covers, each as the way to drop it whole. */
    pickedRuns: new Set<() => void>(),
  });

  /**
   * The RAW mirror. Where each message physically sits on the server.
   *
   * Everything that MUTATES reads from here, and `consent-cutline.ts` states why in the
   * `presentationReader` docblock: a projected reader answers with a presentation rather than a
   * location, and a move needs to know what it is moving from. `notSpamToOhbox` below is the
   * live case — it looks up a sender's quarantined mail by folder to release it.
   */
  const reader = engine.read();
  // The QUEUE, from the projected mirror. See the `presented` parameter.
  const queueReader = presented ?? reader;
  /* THE DERIVED ROWS CARRY WORDS AND A CLOCK: a derived sender's stamp ("Mo", "2. Aug") and a
     screened-out sender's date are minted by the selector, not by a view, so it has to be told
     which language to name them in AND which zone to read them in. The engine defaults the zone to
     UTC because it has no reader to ask; this is the call site that has one, and without it the
     Screener would keep showing the two-hours-behind stamps every other pile has stopped showing.
     The memo re-keys on the locale, so a switch re-derives the segments in the same render rather
     than leaving yesterday's stamps in English until the next mutation; the zone is resolved once
     per session and is not a dependency. */
  const locale = text.locale;
  /* The store's queue page as the mirror holds it, read by the settle below and the onward walk. */
  const firstPage = useMemo(() => screenerWaitingOf(reader), [reader, version]);
  /* Only the Screener's own first frame needs the kept queue now. The other places can defer
     the derivation until idle, and an unknown queue still can't be called empty. */
  const [firstDerived, setFirstDerived] = useState(drawKeptFirst && firstPage !== null);
  useEffect(() => {
    if (!firstDerived) return scheduleFirstDerivation(() => setFirstDerived(true));
  }, [firstDerived]);
  /* …AND FOR THE STORE, where the door reads the queue there: a mirror rebuilt at launch (the
     desktop window) holds no page, and its own derivation lists senders the store does not (a
     contact, a sender decided elsewhere), which flashed "7 waiting" at every start. A page kept
     from the last answer (a persisted mirror) is the store's word already. */
  const storeSettled =
    firstPage !== null ||
    typeof engine.screenerWaitingSettled !== "function" ||
    engine.screenerWaitingSettled();
  const queueSettled = firstDerived && storeSettled;
  const segments = useMemo(
    () =>
      queueSettled
        ? screenerSegments(queueReader, undefined, locale, text.zone(), ownAddresses)
        : UNDERIVED_SEGMENTS,
    [queueReader, version, locale, ownAddresses, queueSettled],
  );
  const s = store.current;
  /* THE DECISIONS THE OUTBOX GAVE UP ON, so the row a given-up decision returns to says so — see
     {@link givenUpRowIds}. Read off the engine's own list, never a copy kept here. */
  const abandonedNow = useSyncExternalStore(
    abandonedSubscriber(engine),
    () => engine.abandoned(),
    () => NO_ABANDONED,
  );

  /* THE QUEUE PAST ITS FIRST PAGE — asked a page per press, held here and never in the mirror.
     Keyed to the first page's `ask`: a new first page restarts the walk from its own cursor. */
  const firstAsk = firstPage?.page.ask ?? -1;
  const [onward, setOnward] = useState<Onward>(ONWARD_NONE);
  const onwardLive = onward.ask === firstAsk ? onward : ONWARD_NONE;
  const onwardRows = useMemo(() => {
    if (onwardLive.rows.length === 0) return [];
    const shown = new Set(segments.waiting.map((x) => senderKey(x.from.address)));
    return screenerRowsOfStore(
      queueReader,
      onwardLive.rows,
      undefined,
      locale,
      text.zone(),
      ownAddresses,
    ).filter((x) => !shown.has(senderKey(x.from.address)));
  }, [onwardLive.rows, segments, queueReader, version, locale, ownAddresses]);
  const nextWaitingCursor = onwardLive.cursor === undefined ? segments.waitingCursor : onwardLive.cursor;
  /* A PRESS BRINGS SOMEBODY NEW. The rows past the page the mirror already shows are the next
     pages' senders too, so a press walks on (a few pages at most) until a page names somebody who
     is not on screen, or the queue ends. */
  const loadMoreWaiting = (): void => {
    if (nextWaitingCursor === null || onwardLive.loading) return;
    const ask = firstAsk;
    const start = nextWaitingCursor;
    setOnward({ ...onwardLive, ask, loading: true, failed: false });
    const settle = (next: (cur: Onward) => Onward) => setOnward((cur) => (cur.ask === ask ? next(cur) : cur));
    const onScreen = new Set(segments.waiting.map((x) => senderKey(x.from.address)));
    for (const r of onwardLive.rows) onScreen.add(senderKey(r.address));
    void (async () => {
      const rows: ScreenerWaitingSenderDTO[] = [];
      let cursor: string | null = start;
      for (let hop = 0; hop < ONWARD_HOPS && cursor !== null; hop++) {
        const page = await engine.screenerWaitingPage(cursor);
        if (page === null) throw new Error("no queue here");
        rows.push(...page.senders);
        cursor = page.nextCursor;
        if (page.senders.some((r) => !onScreen.has(senderKey(r.address)))) break;
      }
      return { rows, cursor };
    })().then(
      (got) =>
        settle((cur) => ({
          ask,
          rows: [...cur.rows, ...got.rows],
          cursor: got.cursor,
          loading: false,
          failed: false,
        })),
      () => settle((cur) => ({ ...cur, loading: false, failed: true })),
    );
  };
  /* ASKED ON MOUNT, which also arms the engine to ask again at every settle that touches the
     gate, a rule or the settings, and after every decision the server takes. */
  useEffect(() => {
    void engine.refreshScreenerWaiting().catch(() => {
      /* the device's own count stands, and says so */
    });
  }, [engine]);
  // Keep the failure report tied to the current account even after leaving the Screener.
  const heldFiling = useMemo<{
    canFile: () => boolean;
    onFailure: () => void;
    opened: boolean;
    blocked: boolean;
  }>(
    () => ({ canFile: () => false, onFailure: () => {}, opened: false, blocked: false }),
    [engine, mirrorAccount],
  );
  useLayoutEffect(() => {
    const wasBlocked = heldFiling.blocked;
    heldFiling.blocked = role.mode === "blocked";
    heldFiling.canFile = () =>
      !heldFiling.blocked &&
      activeMirror.current?.engine === engine &&
      activeMirror.current.account === mirrorAccount;
    heldFiling.onFailure = () => {
      if (confirmedSyncEngine(engine) !== null) toast(t("heldReleaseFailed"));
    };
    if (heldFiling.opened && wasBlocked && !heldFiling.blocked) engine.fileHeldDecisions(heldFiling);
    return () => {
      heldFiling.canFile = () => false;
      heldFiling.onFailure = () => {};
    };
  }, [engine, heldFiling, mirrorAccount, role.mode, t, toast]);
  const rereadWaiting = (): void => {
    void engine.refreshScreenerWaiting().catch(() => {
      /* as above */
    });
    heldFiling.opened = true;
    engine.fileHeldDecisions(heldFiling);
  };

  // Both of these end up inside toast and confirmation SENTENCES, so both name the sender the way
  // a person reads them — an internationalized domain decoded (`idn.ts`). The rule, the mutation
  // and the screening key below all read `x.from.address` / `sender.address` directly.
  const senderLabel = (x: ScreenerSenderDTO) => displayAddressee(x.from.name, x.from.address);
  const scopeText = (x: ScreenerSenderDTO, scope: DecisionScope) =>
    scope === "domain"
      ? t("wholeDomain", { domain: displayDomainLabel(x.from.address) })
      : displayAddress(x.from.address);

  /** A derived row's held ids ARE message ids; a fixture row's are not. */
  const heldMessageIds = (sender: ScreenerSenderDTO): string[] =>
    sender.derived ? sender.held.map((h) => h.id) : [];

  const waitingInScope = (sender: ScreenerSenderDTO, scope: DecisionScope): ScreenerSenderDTO[] => {
    if (scope === "sender") return [sender];
    const own = senderKey(sender.from.address);
    const domain = domainOfAddress(own);
    return [
      sender,
      ...undecided.filter((row) => {
        const key = senderKey(row.from.address);
        return key !== own && domainOfAddress(key) === domain;
      }),
    ];
  };

  /** What a card press files ({@link cardReach}): its own row, then every other row still undecided on screen, off the RAW mirror. */
  const reachOf = (sender: ScreenerSenderDTO, scope: DecisionScope): CardReach => {
    const rows = waitingInScope(sender, scope).map((row) => ({
      address: row.from.address,
      heldIds: heldMessageIds(row),
    }));
    return cardReach(engine.read(), rows, sender.from.address, scope);
  };

  /** The held letters a demoting press moves, by the server's posture and verdict of each (`unsubscribe-claim.ts`). */
  const unsubLetters = (sender: ScreenerSenderDTO, scope: DecisionScope) => {
    const own = senderKey(sender.from.address);
    const domain = domainOfAddress(own);
    const rows =
      scope === "domain"
        ? [
            sender,
            ...undecided.filter(
              (x) =>
                senderKey(x.from.address) !== own && domainOfAddress(senderKey(x.from.address)) === domain,
            ),
          ]
        : [sender];
    const reader = engine.read();
    // A fixture row's held mail carries its own posture and no verdict; a derived row's is the mirror's.
    return rows
      .filter((x) => !isHeldSpam(x))
      .flatMap((x) =>
        x.held.map((h) =>
          x.derived
            ? unsubscribeLetterOf(reader, h.id)
            : { posture: h.unsubscribe ?? null, authVerdict: null },
        ),
      );
  };
  /**
   * No request goes to this sender. A screen-out of a list's claims the store files alone sends nothing
   * (`screener-apply.ts`), and an answer of Spam that waited for a person's word is no newsletter: asking a stranger
   * who may be a fraud to stop only tells them that somebody reads here.
   */
  const asksNothing = (sender: ScreenerSenderDTO, scope: DecisionScope): boolean =>
    (scope === "sender" && sender.checked?.claimsOnly === true) || isHeldSpam(sender);
  const unsubClaimOf = (sender: ScreenerSenderDTO, scope: DecisionScope): UnsubscribeClaim => {
    if (asksNothing(sender, scope)) return "none";
    // Armed by the press's own path: only a decide at the gate licenses a request (`atTheGate`).
    return unsubscribeClaim({
      armed: autoUnsubscribe && atTheGate(sender.id, sender.derived === true),
      letters: unsubLetters(sender, scope),
    });
  };

  /**
   * DOES A PRESS ON THIS ROW TAKE THE DECIDE ROUTE? The RAW mirror's answer (#116): a fixture row and
   * a representative the store alone holds are at the gate; a derived one only while it is physically
   * in `ohmail/Screener`. Past the gate the press writes a rule, which licenses no request.
   */
  const atTheGate = (id: string, derived: boolean): boolean => {
    const rawRep = engine.read().get<EngineMessage>("message", id);
    const storeRep = rawRep == null && (screenerWaitingNames(engine.read(), id) || onwardIds.current.has(id));
    return !derived || storeRep || (rawRep != null && physicalFolderOf(rawRep) === FOLDER_OF_VIEW.screener);
  };

  /** A sender with a decision of its own in flight here — pressed, restored from the journal, or with the organizer. */
  const decidedHere = (address: string, except: string): boolean => {
    const k = senderKey(address);
    for (const [pid, e] of s.pending)
      if (pid !== except && senderKey(e.sender.from.address) === k) return true;
    if (inherited.current.some(({ intent: r }) => r.id !== except && senderKey(r.from.address) === k))
      return true;
    return outstandingFor(address) !== undefined;
  };

  /**
   * Move a sender's whole bag and COUNT WHAT BECAME OF IT. This was `for (…) void
   * engine.mutate(…)` — the release family's whole bug: a refused move rolled the overlay back
   * (the row reappeared) while the press-time toast went on stating the release as done. It then
   * answered landed-or-not, which is the half that was still wrong: a move the SERVER recorded
   * for the organizing install counted as landed, so a release on a mailbox this install only
   * reads reported mail as released that had not moved. Three counts, because the three endings
   * are three different things to tell somebody. Empty ⇒ three zeros; a rejected promise is a
   * refusal. `ruled`: the release rewrites the sender's rule, so its letters go as that rule's
   * (`pressRule`) and the next decision about the sender moves them too.
   */
  const moveAll = (ids: string[], folder: Folder, ruled: boolean): Promise<PressVerdict[]> =>
    Promise.all(
      ids.map(async (messageId) => {
        // EACH LETTER IN ITS OWN HAND: a move that throws on the spot — the client failing, not the
        // wire answering — is that letter's refusal alone. Left to run free it would abort the whole
        // map and leave the letters after it never attempted, and the one before it uncounted.
        try {
          return pressVerdict(await engine.mutate(releaseMove(messageId, folder, ruled)));
        } catch {
          return PRESS_THREW;
        }
      }),
    );

  /**
   * A release is two halves now, and the answer is their conjunction. The rule half was missing (live,
   * 2026-08-19): a sender with an enabled rule pointing at `ohmail/Quarantine` presents INBOX and Screener
   * mail in Spam, so a release of bare `move`s failed twice — a move for mail already at the destination is
   * the engine's local 404, and the moves that landed were re-presented by the rule. Callers pass the rule
   * rewrites ({@link holdingRules} → `rule_update`/`rule_delete`) beside moves covering only mail
   * physically in the segment's folder ({@link physicallyHeldIn}); the server's retro pass makes the rest
   * physical later. Both halves watched on `moveAll`'s doctrine; NOTHING TO DO is a refusal — a press that
   * can dispatch neither cannot change what the reader sees.
   */
  const releaseHeld = (
    ruleMutations: EngineMutation[],
    moveIds: string[],
    folder: Folder,
  ): Promise<PressVerdict[]> => {
    if (ruleMutations.length === 0 && moveIds.length === 0) return Promise.resolve([PRESS_THREW]);
    const rules = Promise.all(
      ruleMutations.map(async (m) => {
        try {
          return pressVerdict(await engine.mutate(m));
        } catch {
          return PRESS_THREW;
        }
      }),
    );
    return Promise.all([rules, moveAll(moveIds, folder, writesTheRule(ruleMutations))]).then(
      ([rules, moves]) => [...rules, ...moves],
    );
  };

  /**
   * THE RECORD OF A RELEASE THAT WAS DISPATCHED: each result beside the mutation that earned it,
   * in dispatch order — the writes first and the moves after, the order `releaseHeld` answers in —
   * and only the presses that STOOD owe a way back, read off the pre-press mirror, per message.
   * The membership is the ids this press named; it is never read from the pile at Undo time.
   */
  const keptOf = (
    collect: KeptReleaseCollector,
    sender: ScreenerSenderDTO,
    held: KeptHold | null,
    writes: readonly EngineMutation[],
    moves: readonly string[],
    folder: Folder,
    ruled: boolean,
    /**
     * Each move's way back, read off the pre-press state AT THE PRESS and aligned with `moves`:
     * the view is live, and an answer arrives after the overlay has already filed the letter.
     */
    pressInverses: ReadonlyArray<ReadonlyArray<EngineMutation>>,
    /** The held rule write's way back — owed only where a hold stands that a later Undo may find cannot be cancelled. */
    ruleInverses: ReadonlyArray<EngineMutation>,
    verdicts: readonly PressVerdict[],
    /** The sentence this release's own path would have said; the record carries it for a part that stood. */
    said: string,
  ): void => {
    const moveOf = (messageId: string): EngineMutation => releaseMove(messageId, folder, ruled);
    const status = keptStatusOf(verdicts);
    collect({
      sender,
      held,
      sent: [
        ...writes.map((mutation, i) => ({ mutation, verdict: verdicts[i] ?? PRESS_THREW })),
        ...moves.map((messageId, i) => ({
          mutation: moveOf(messageId),
          verdict: verdicts[writes.length + i] ?? PRESS_THREW,
        })),
      ],
      inverses: moves.flatMap((_messageId, i) => {
        const verdict = verdicts[writes.length + i];
        return verdict !== undefined && keptStands(verdict) ? (pressInverses[i] ?? []) : [];
      }),
      ruleInverses,
      pin: null,
      status,
      sentence: status === "done" ? said : null,
    });
  };

  /** A press no window raised: nothing was held and no rule way back is owed — the writes' and
   *  the moves' verdicts are the whole answer. */
  const keptNoWindow = (
    collect: KeptReleaseCollector,
    sender: ScreenerSenderDTO,
    writes: readonly EngineMutation[],
    moves: readonly string[],
    folder: Folder,
    pressInverses: ReadonlyArray<ReadonlyArray<EngineMutation>>,
    verdicts: readonly PressVerdict[],
    said: string,
  ): void => {
    keptOf(
      collect,
      sender,
      null,
      writes,
      moves,
      folder,
      writesTheRule(writes),
      pressInverses,
      [],
      verdicts,
      said,
    );
  };

  const releaseWaitSentence = (verdicts: readonly PressVerdict[], sender: string): string => {
    const retries = verdicts.filter((v) => v.kind === "queued" && v.wait === "retry");
    const retry = retries.find((v) => v.kind === "queued" && v.failed) ?? retries[0];
    if (retry?.kind === "queued") {
      const wait = queuedSentence(retry, browserOffline());
      return t(
        wait === "failing"
          ? "toastReleaseRetryFailing"
          : wait === "queued"
            ? "toastReleaseRetryOffline"
            : "toastReleaseRetryUnsent",
        { sender },
      );
    }
    const { holder } = tallyVerdicts(verdicts);
    return holder
      ? t("toastReleaseQueued", { sender, name: holder })
      : t("toastReleaseQueuedUnknown", { sender });
  };

  /**
   * WHAT A RELEASE ANSWERED, as one sentence. A refusal anywhere makes the release refused — this
   * is one act to the reader and a release that moved four of five has not happened. Nothing
   * refused but something waiting is the queued sentence, which is the one this reading exists
   * for: the row stays, and it says what it is waiting on rather than reporting a release.
   */
  const releaseSaid = (
    verdicts: readonly PressVerdict[],
    sender: ScreenerSenderDTO,
    segment: "screened" | "spam",
    /** A collector in hand: the marks and the wait still happen, the sentence does not — the press speaks. */
    collect?: KeptReleaseCollector,
  ): boolean => {
    const tally = tallyVerdicts(verdicts);
    if (tally.refused > 0) {
      refuseRelease(sender, segment, collect);
      return false;
    }
    if (tally.queued > 0) {
      for (const id of refusalKeys(sender)) s.refused.add(id);
      bump();
      if (collect === undefined) {
        toast(releaseWaitSentence(verdicts, senderLabel(sender)), { duration: UNDO_MS });
      }
      return false;
    }
    clearRefused(sender);
    return true;
  };

  const sendRuleRelease = (
    window: ScreenerReleaseWindow,
    sender: ScreenerSenderDTO,
    segment: "screened" | "spam",
    wanted: Folder,
    change: Extract<EngineMutation, { kind: "rule_update" | "rule_create" }>,
    moveIds: string[],
    sentence: string,
    after?: (ok: boolean) => void,
    collect?: KeptReleaseCollector,
  ): void => {
    const pre = engine.verbRead();
    const from = segment === "spam" ? FOLDER_OF_VIEW.spam : FOLDER_OF_VIEW.screened;
    const prior =
      change.kind === "rule_update"
        ? pre.get<RuleDTO>("rule", change.ruleId)
        : oneRowPerKey(
            pre
              .list<RuleDTO>("rule")
              .filter(
                (r) =>
                  r.kind === "sender" &&
                  ruleMatchKey(r.match) === ruleMatchKey(change.match) &&
                  !r.subjectContains?.trim() &&
                  !r.bodyContains?.trim(),
              ),
          )[0];
    const messageIds = moveIds.slice(0, SCREENER_RELEASE_MOVE_MAX);
    const release = {
      messageIds,
      from,
      to: wanted,
      ...(change.kind === "rule_create" && prior ? { existingRuleId: prior.id } : {}),
    };
    const reverse = { messageIds, from: wanted, to: from };
    const request: EngineMutation = { ...change, release };
    void window.send(request).then(
      (result) => {
        const verdict = result.pendingWith
          ? pressVerdict({ status: "awaiting_organizer", queuedWith: result.pendingWith })
          : pressVerdict(result);
        const ok = releaseSaid([verdict], sender, segment, collect);
        after?.(ok);
        const undo: EngineMutation[] =
          ok && result.status === "confirmed"
            ? prior
              ? [
                  {
                    kind: "rule_update",
                    ruleId: result.entityId ?? prior.id,
                    destination: prior.destination,
                    applyRetro: false,
                    keepProvenance: true,
                    ...(!prior.enabled ? { enabled: false } : {}),
                    ...(prior.provenance === "manual" ? {} : { restoreProvenance: prior.provenance }),
                    release: reverse,
                  },
                ]
              : result.entityId
                ? [{ kind: "rule_delete", ruleId: result.entityId, release: reverse }]
                : []
            : [];
        if (collect !== undefined) {
          // The receipt is the request as sent and the answer it came back as; the reversal is
          // ready only where the rule really landed. Nothing was held, so no rule way back is owed.
          const status = keptStatusOf([verdict]);
          collect({
            sender,
            held: null,
            sent: [{ mutation: request, verdict }],
            inverses: undo,
            ruleInverses: [],
            pin: null,
            status,
            sentence: status === "done" ? sentence : null,
          });
          return;
        }
        if (!ok || result.status !== "confirmed") return;
        window.toastWithUndo(
          sentence,
          undo,
          undo.length ? { undone: ts("toastRoutingUndoneRules") } : undefined,
        );
      },
      () => {
        refuseRelease(sender, segment, collect);
        after?.(false);
        if (collect !== undefined) {
          collect({
            sender,
            held: null,
            sent: [{ mutation: request, verdict: PRESS_THREW }],
            inverses: [],
            ruleInverses: [],
            pin: null,
            status: "refused",
            sentence: null,
          });
        }
      },
    );
  };

  /**
   * The record of a press whose rule write is held whole: nothing was sent, so the record's own
   * way back is empty and the restoration is owed as the rule's — the letters riding once inside
   * its release. Refused where the window would not hold the press at all.
   */
  const keptHeldRule = (
    collect: KeptReleaseCollector,
    sender: ScreenerSenderDTO,
    held: KeptHold | null,
    ruleInverses: ReadonlyArray<EngineMutation>,
    status: "refused" | "done",
    /** The sentence this release's own path would have said, carried for the part that stood. */
    said: string,
  ): void => {
    collect({
      sender,
      held,
      sent: [],
      inverses: [],
      ruleInverses,
      pin: null,
      status,
      sentence: status === "done" ? said : null,
    });
  };

  /**
   * THE ENDING OF A HELD RELEASE, as the group's collector hears it — lifted out of the press so
   * the press stays within its line limit. The jar LOST the press (a rule write was owed and the
   * hold was not kept) and sent it at once: this answer is the press's own result — the dispatch
   * promise the window handed over, consumed here and never re-sent — so what really landed is
   * recorded and nothing is owed an Undo, for the record the jar would have carried is gone.
   * Otherwise a late refusal or wait is this path's to speak (the collector stays out), as it has
   * always been. `jar.kept` is set the moment the hold answers, before this fires.
   */
  const holdReleaseEnded = (
    results: readonly RoutingSendResult[],
    heldRuleWrite: boolean,
    collect: KeptReleaseCollector | undefined,
    jar: { kept: boolean },
    sender: ScreenerSenderDTO,
    segment: "screened" | "spam",
    sentence: string,
    after: ((ok: boolean) => void) | undefined,
  ): void => {
    const verdicts = results.map(pressVerdict);
    if (heldRuleWrite && collect !== undefined && !jar.kept) {
      const status = keptStatusOf(verdicts);
      collect({
        sender,
        held: null,
        sent: [],
        inverses: [],
        ruleInverses: [],
        pin: null,
        status,
        sentence: status === "done" ? sentence : null,
      });
      if (status !== "done") after?.(false);
      return;
    }
    if (verdicts.some((verdict) => verdict.kind === "refused" || verdict.kind === "queued")) {
      releaseSaid(verdicts, sender, segment);
      after?.(false);
    }
  };

  /**
   * A release files the named letters and changes the sender's rule together. Undo uses the
   * same request to restore both. Back to Waiting still holds its rule removal for Undo.
   */
  const releaseWithUndo = (
    sender: ScreenerSenderDTO,
    segment: "screened" | "spam",
    dest: DecisionDestination | "screener",
    ruleMutations: EngineMutation[],
    moveIds: string[],
    sentence: string,
    after?: (ok: boolean) => void,
    /** A collector in hand: every path below hands its real result to it and says nothing itself. */
    collect?: KeptReleaseCollector,
  ): boolean => {
    if (!releaseWindow || (ruleMutations.length === 0 && moveIds.length === 0)) return false;
    const wanted = FOLDER_OF_VIEW[dest];
    const pre = engine.verbRead();
    const ruled = writesTheRule(ruleMutations);
    /* Each move's way back is read HERE, at the press: the view is live, and an answer arrives
       after the overlay has already filed the letter — a later read would find it gone home. */
    const pressInverses = moveIds.map((messageId) =>
      inverseOfPress(pre, releaseMove(messageId, wanted, ruled)),
    );
    const change = ruleMutations[0];
    if (dest !== "screener" && change && (change.kind === "rule_update" || change.kind === "rule_create")) {
      sendRuleRelease(releaseWindow, sender, segment, wanted, change, moveIds, sentence, after, collect);
      return true;
    }
    const heldRuleWrite =
      dest === "screener" && ruleMutations.every((mutation) => mutation.kind === "rule_update");
    /* The two halves are read apart, not computed twice: the whole is what the window's own Undo
       dispatches, and the rule half alone is what the record owes as its `ruleInverses`. */
    const rulePart = holdRuleInverses(pre, ruleMutations, moveIds, dest);
    const inverses = [...rulePart, ...holdMoveInverses(pre, moveIds, wanted, ruled, heldRuleWrite)];
    const address = sender.from.address;
    /* The press id is minted ONCE and kept: the hold records it, and every cancellation this
       press raises names it, so an Undo that outlives its press can never cancel the newer
       decision that replaced it in the window. */
    const pressId = crypto.randomUUID();
    /* Registered before the hold: the group hears this press's ending through the collector. */
    const observer = ruleMutations.length > 0 ? collect?.register?.({ id: pressId, address }) : undefined;
    /* Whether the jar KEPT this press. The hold answers synchronously; the dispatch's answer lands
       at the earliest a microtask later, so the after callback reads this already set. */
    const jar = { kept: false };
    const held =
      ruleMutations.length > 0 &&
      releaseWindow.hold({
        id: pressId,
        seedId: sender.id,
        address,
        from: segment === "spam" ? FOLDER_OF_VIEW.spam : FOLDER_OF_VIEW.screened,
        dest,
        messageIds: moveIds,
        ...(observer ? { onSend: observer.onSend, onSuperseded: observer.onSuperseded } : {}),
        after: (results) =>
          holdReleaseEnded(results, heldRuleWrite, collect, jar, sender, segment, sentence, after),
      }).held;
    jar.kept = held;
    observer?.held(held);
    if (heldRuleWrite) {
      if (!held) {
        /* The jar would not hold this press: it went at once. A collector is told through the
           after callback above, when the dispatch's own answer lands — not with a refusal here,
           for the press was sent and may well have stood. */
        if (collect === undefined) toast(`${sentence} ${tSession("noUndoHere")}`);
        return true;
      }
      if (collect !== undefined) {
        // THE RECORD IS AT THE PRESS: the hold is open under this press's id and nothing has been
        // sent — the restoration is owed as the rule's way back, the letters riding once inside it.
        keptHeldRule(collect, sender, { kind: "window", id: pressId }, rulePart, "done", sentence);
        return true;
      }
      releaseWindow.toastWithUndo(sentence, inverses, {
        cancel: () => releaseWindow.cancel(address, pressId),
        skipInversesOnCancel: true,
        undone: ts("toastRoutingUndoneRules"),
      });
      return true;
    }
    void moveAll(moveIds, wanted, ruled).then((verdicts) => {
      if (held && verdicts.some((verdict) => verdict.kind === "refused"))
        cancelOnRefusal(releaseWindow, address, pressId, observer);
      const ok = releaseSaid(verdicts, sender, segment, collect);
      after?.(ok);
      if (collect !== undefined) {
        // Each result keeps its own message's id; only the moves that STOOD owe a way back. A
        // window press the jar LOST went at once and owes NO way back — see holdReleaseEnded: a way
        // back built here would let the Undo claim a sender the group cannot hold, cancel or reverse.
        const lostWindowPress = ruleMutations.length > 0 && !held;
        keptOf(
          collect,
          sender,
          held ? { kind: "window", id: pressId } : null,
          [],
          moveIds,
          wanted,
          ruled,
          lostWindowPress ? [] : pressInverses,
          held ? rulePart : [],
          verdicts,
          sentence,
        );
      }
      if (!ok) return;
      // A jar that refused the record sent the rule at once, so no Undo is on offer.
      if (ruleMutations.length > 0 && !held) {
        if (collect === undefined) toast(`${sentence} ${tSession("noUndoHere")}`);
        return;
      }
      if (held && collect === undefined) releaseWindow.restart(address, pressId);
      if (collect !== undefined) return;
      releaseWindow.toastWithUndo(
        sentence,
        inverses,
        held
          ? { cancel: () => releaseWindow.cancel(address, pressId), undone: ts("toastRoutingUndoneRules") }
          : undefined,
      );
    });
    return true;
  };

  /**
   * The held ids whose mail is PHYSICALLY in `folder` — the only ones a release may move.
   *
   * The RAW mirror, deliberately: `sender.held` was minted over the projected reader, where a
   * rule-held message reports the segment as its folder. Asking to move a message that is
   * already at the destination is `mutationEffects`' empty answer, which `Engine.mutate` turns
   * into a rolled-back 404 WITH NOTHING SENT — the deterministic half of the release failure.
   */
  const physicallyHeldIn = (raw: EntityReader, sender: ScreenerSenderDTO, folder: Folder): string[] =>
    heldMessageIds(sender).filter((id) => raw.get<EngineMessage>("message", id)?.folder === folder);

  /**
   * The row came back and it says so — the durable half, with no sentence attached. Separate
   * from the toast because the two have different owners: the MARK belongs to every failure
   * path without exception; the SENTENCE only where nothing else describes it better — the
   * past-the-gate branch answers `toastRuleFailed` (a lost RULE, and the mail really did move),
   * and a BULK raises one summary for the run (a per-row refusal toast would replace the
   * summary of everything that worked). `bump()` because the store is a ref: without it the
   * mark appears on the next unrelated render — the shape the defect wore.
   */
  const markRefused = (id: string) => {
    s.refused.add(id);
    bump();
  };

  /**
   * A refusal with nothing better to say: mark the row and name the sender.
   * `quiet` is the bulk's own flag, threaded from `decide` through
   * {@link ScreenerIntent} — the same flag that suppresses the per-row
   * optimistic toast, so both toasts are suppressed by one decision rather
   * than two guesses about the caller. It takes the INTENT, not the live
   * entry, which lets a decision restored from the journal report its own
   * refusal in the same words — all it needs is a name for the sentence,
   * and the intent carries it.
   */
  const refuse = (d: ScreenerIntent, err?: Parameters<typeof organizerRefusalOf>[0]) => {
    markRefused(d.id);
    if (d.quiet) return;
    const sender = displayAddressee(d.from.name, d.from.address);
    // A refusal that names its reason says it, in place of "try it again", which would not help.
    const why = whyOf(err);
    toast(why ? `${t("toastDecideNotSaved", { sender })} ${why}` : t("toastDecideFailed", { sender }), {
      duration: UNDO_MS,
    });
  };

  /**
   * The decision landed with the organizer, not on this machine — record it
   * and say so. NOT a refusal and never through {@link refuse}: `s.refused`
   * means "the wire would not take your decision", and the wire took this
   * one; what has not happened is the FILING, and the replacing sentence
   * says exactly that and names who owes it. The key is the address for a
   * sender-scope decision and the DOMAIN for a domain-scope one, so a
   * domain decision excludes the domain — what the organizer will apply,
   * and therefore what the queue must stop asking about.
   */
  const markQueued = (d: ScreenerIntent, holder: string | null) => {
    const at = d.from.address.lastIndexOf("@");
    const subject = d.scope === "domain" && at >= 0 ? d.from.address.slice(at + 1) : d.from.address;
    s.queued.set(senderKey(subject), {
      subject,
      scope: d.scope,
      decidedAt: new Date(d.at).toISOString(),
      holder,
    });
    bump();
  };

  /**
   * Every id this row could come back under — the rep plus the sender's whole derived bag.
   * `markRefused` marks one id, right for a queue row whose representative cannot change under
   * the mark. A RELEASE can change the representative: a derived Screened-out/Spam row's id is
   * the sender's NEWEST message in that folder, so release five, have the newest land and an
   * older one refused, and the returning row is minted on a different message — a mark on the
   * pressed id renders as nothing: the silent rollback again. Marking the bag means whichever
   * message remains carries the note. `heldMessageIds`, not `sender.held`: a fixture row's held
   * ids are not message ids (it answers `[]` there).
   */
  const refusalKeys = (sender: ScreenerSenderDTO): string[] => [sender.id, ...heldMessageIds(sender)];

  /**
   * A FRESH ATTEMPT CLEARS THE OLD NOTE — the reversal family's counterpart to the
   * `s.refused.delete(id)` at the top of `decide`, and for the identical reason: the note says
   * "your last press did not land", and leaving it on a row the reader has just pressed again
   * would make it say that about the new press before the wire has been asked.
   *
   * Bumps, so the note is gone in the same frame as the press rather than on the next unrelated
   * render. Also called on SUCCESS, so a sender whose mail is released for real leaves no stale key
   * behind to mark a row minted on the same message later.
   */
  const clearRefused = (sender: ScreenerSenderDTO) => {
    for (const id of refusalKeys(sender)) s.refused.delete(id);
    bump();
  };

  /**
   * A reversal the wire would not take — "Allow", "Not spam → Ohbox",
   * "Not spam → Screener". Its own sentence rather than `toastDecideFailed`,
   * which says "… is back in the queue" — none of these rows go there: a
   * refused release leaves the sender exactly where they were, in the
   * segment the reader pressed in. `segment` is the id, not a label, so the
   * mapping to words lives here once — the toast has to name a real pile.
   * No `quiet` flag: there is no bulk on these segments; every press is one
   * sender from a confirm strip.
   */
  const refuseRelease = (
    sender: ScreenerSenderDTO,
    segment: "screened" | "spam",
    /** A collector in hand: the mark still lands, the sentence belongs to the press that raised it. */
    collect?: KeptReleaseCollector,
  ) => {
    for (const id of refusalKeys(sender)) s.refused.add(id);
    bump();
    if (collect !== undefined) return;
    toast(
      t("toastReleaseFailed", {
        sender: senderLabel(sender),
        place: segment === "spam" ? t("segSpam") : t("segScreened"),
      }),
      { duration: UNDO_MS },
    );
  };

  /**
   * THE LIVE ENTRY, AS THE DURABLE RECORD OF ONE DECISION.
   *
   * The trim rather than the row — see {@link ScreenerIntent} for what is left out and why
   * (`ScreenerSenderDTO.held` carries every held message in full; a bulk over a busy queue would
   * put megabytes of mail text in `localStorage` to record five fields).
   */
  const intentOf = (id: string, entry: PendingEntry): ScreenerIntent => ({
    v: 1,
    id,
    dest: entry.dest,
    ...(entry.alwaysFrom ? { alwaysFrom: entry.alwaysFrom } : {}),
    read: entry.read,
    scope: entry.scope,
    quiet: entry.quiet,
    at: entry.at,
    derived: entry.sender.derived === true,
    ...(entry.sender.ai?.id ? { shownSuggestionId: entry.sender.ai.id } : {}),
    /**
     * Only when they are load-bearing — the same predicate `dispatchDecision` guards the `mark_seen` batch with
     * (`derived && read`), so gating the list here changes no behaviour and
     * keeps the journal small. Not micro-optimisation: `held` is every held
     * message and a bulk over a busy queue is hundreds of senders — a
     * demoting bulk would put tens of thousands of ids in `localStorage`
     * for a flag none will be asked about, and a quota refusal there is
     * swallowed, losing the whole journal silently — the one thing this
     * file exists to prevent, reached through its own storage.
     */
    heldIds: entry.sender.derived === true && entry.read ? heldMessageIds(entry.sender) : [],
    from: { name: entry.sender.from.name ?? null, address: entry.sender.from.address },
    ...(entry.applyRetro !== undefined ? { applyRetro: entry.applyRetro } : {}),
    ...(entry.confirmedIds !== undefined
      ? {
          confirmedIds: [...entry.confirmedIds],
          inboxIds: entry.inboxIds ?? [],
        }
      : {}),
    ...(entry.seedMove
      ? {
          seed: {
            id: entry.seedMove.messageId,
            folder: entry.seedMove.folder,
            from: entry.seedMove.from ?? null,
          },
        }
      : {}),
    // A card press: the INBOX letters its scope shows, the domain's other senders' included (`reachOf`).
    ...(entry.confirmedIds === undefined && entry.applyRetro === undefined && entry.sender.derived === true
      ? { inboxIds: reachOf(entry.sender, entry.scope).inboxIds }
      : {}),
  });

  const commit = (id: string) => {
    const entry = s.pending.get(id);
    if (!entry) return;
    clearTimeout(entry.commitTimer);
    clearTimeout(entry.outTimer);
    s.pending.delete(id);
    s.out.delete(id);
    // Once any row is sent, the offer can no longer reverse the whole decision.
    entry.offer?.abort();
    if (entry.dest === "spam" && entry.sender.derived) {
      const ids =
        entry.confirmedIds === undefined ? null : new Set([...entry.confirmedIds, ...(entry.inboxIds ?? [])]);
      const held =
        ids === null ? entry.sender.held : entry.sender.held.filter((letter) => ids.has(letter.id));
      if (held.length) s.pins = [{ ...entry.sender, held }, ...s.pins];
    }
    s.overrides.delete(id);
    const record = { sender: senderKey(entry.sender.from.address) };
    s.decidedHere.set(id, record);
    const intent = intentOf(id, entry);
    if (entry.deferredUnsubscribeIds?.length) {
      intent.unsubscribeIds = bulkUnsubscribeIds(entry.sender, entry.scope, entry.deferredUnsubscribeIds);
    }
    dispatchDecision(intent, entry, () => {
      if (s.decidedHere.get(id) !== record) return;
      s.decidedHere.delete(id);
      bump();
    });
    bump();
  };

  /**
   * Send one decision — the only path to the wire, taken by the live timer AND the boot replay.
   * It takes a {@link ScreenerIntent}, not a {@link PendingEntry}: the live commit holds a full
   * DTO, the boot replay holds a record read off disk by a session that never saw the row —
   * written twice this would be two implementations of one rule, so it is written once in the
   * vocabulary both speak (`intentOf` adapts). The decision leaves the record on disk with its answer,
   * never before: until then the other tabs hide its sender, and a tab closed in between leaves the
   * letters that follow the answer to the next one. The key makes a second sending the first.
   */
  // Re-read the raw folder at dispatch, and narrow the journal on every observed queue change.
  const confirmedAtGate = (
    ids: readonly string[],
    address: string,
    scope: DecisionScope,
    derived: boolean,
  ): string[] => {
    const reader = engine.read();
    const key = senderKey(address);
    const matches = (from: string) =>
      scope === "domain"
        ? domainOfAddress(senderKey(from)) === domainOfAddress(key)
        : senderKey(from) === key;
    return ids.filter((id) => {
      const row = reader.get<EngineMessage>("message", id);
      if (row)
        return (
          physicalFolderOf(row) === FOLDER_OF_VIEW.screener &&
          matches(row.from.address) &&
          (mirrorAccount === null || row.accountId === mirrorAccount)
        );
      return (
        !derived ||
        waitingNow.current.some(
          (sender) =>
            matches(sender.from.address) &&
            sender.held.some((letter) => letter.id === id) &&
            atTheGate(id, true),
        )
      );
    });
  };

  const bulkUnsubscribeIds = (
    sender: ScreenerSenderDTO,
    decisionScope: DecisionScope,
    ids: readonly string[],
  ): string[] => {
    if (!autoUnsubscribe || asksNothing(sender, decisionScope)) return [];
    const reader = engine.read();
    // A whole domain may hold such a sender beside the one that was pressed.
    // Read from the queue as it is now: an answer that came while Undo stood holds the request too.
    const suspect = new Set(
      waitingNow.current.filter(isHeldSpam).flatMap((x) => [x.id, ...x.held.map((h) => h.id)]),
    );
    return confirmedAtGate(ids, sender.from.address, decisionScope, sender.derived === true).filter(
      (id) => !suspect.has(id) && unsubscribeMayAsk(unsubscribeLetterOf(reader, id)),
    );
  };

  /** Requests that did not go through, said once for all the senders of one press: their answers come one by one. */
  const sayUnsubscribesLeft = (count: number, dest: DecisionDestination, sentAt: number): void => {
    const before = s.unsubscribesLeft;
    const together = before?.dest === dest && Math.abs(sentAt - before.sentAt) <= ONE_PRESS_MS;
    s.unsubscribesLeft = { sentAt, dest, count: count + (together ? before.count : 0) };
    toast(t("toastUnsubLeft", { count: s.unsubscribesLeft.count, place: piles[dest] }));
  };

  /**
   * Under the decision's own key, so that a second sending by another tab or after a restart is the first. Where fewer
   * letters wait by then, its words differ, and the server says that it has had this key already: the decision stands.
   */
  const sendOnce = async (m: EngineMutation, key: string): Promise<MutationResult> => {
    const r = await engine.mutate(m, { key });
    if (r.status === "rolled_back" && r.error?.code === "idempotency_replay") {
      // The engine has it on its list of what the server refused, and it is not.
      await engine.discardAbandoned(r.id);
      // What it did is not in the mirror yet.
      void engine.syncOnce().catch(() => {});
      const { error: _had, ...answer } = r;
      return { ...answer, status: "confirmed" };
    }
    return r;
  };

  const dispatchDecision = (
    d: ScreenerIntent,
    kept: { readonly press: string; readonly key: string },
    forgetDecision?: () => void,
  ) => {
    const mine = journal.current;
    const done = () => {
      if (kept.press !== "") mine?.handOff(kept.press, d.id);
    };
    /* This Screener left while the answer was on its way: the record stands, and whoever has it now asks again under
       the same key, hears the same answer and does what follows it. */
    const leftToNext = () => kept.press !== "" && journal.current !== mine;
    const derived = d.derived;
    const heldIds = d.heldIds;
    const confirmed =
      d.confirmedIds === undefined
        ? undefined
        : confirmedAtGate(d.confirmedIds, d.from.address, d.scope, derived);
    const mayReport = () =>
      activeMirror.current?.engine === engine &&
      activeMirror.current.account === mirrorAccount &&
      confirmedSyncEngine(engine) !== null;
    const mayDispatch = () => confirmed === undefined || mayReport();
    const skipped = (reason: "account" | "empty") => {
      done();
      forgetDecision?.();
      s.pins = s.pins.filter((pin) => pin.id !== d.id);
      // A changed session must not see the previous account's sender in a toast.
      if (reason === "account") markRefused(d.id);
      else refuse(d);
      console.warn("ohmail: screener decision not applied", { reason });
      return false;
    };
    if (!mayDispatch()) return skipped("account");
    /* What moved is said only while it is the moment the decision was done; the press said the decision already. */
    const sentAt = Date.now();
    const prompt = () => Date.now() - sentAt <= LATE_ANSWER_MS;
    let explained = false;
    const explainDecision = (retro: boolean): boolean => {
      if (explained || d.quiet || !mayReport() || !prompt()) return true;
      const verdict = decisionVerdict?.(engine, d, retro);
      // Withhold the generic success sentence too when the confirmed account has changed.
      if (verdict === null || !mayReport()) return true;
      if (verdict === undefined || verdict.key === "none") return false;
      // A rule that kept mail is news at any time. A count of an earlier press would cover the sentence of a later one.
      if (d.at < s.pressedAt && verdict.key !== "kept" && verdict.key !== "keptMany") return true;
      const domain = d.scope === "domain" ? domainOfAddress(d.from.address) : null;
      const sender = domain === null ? displayAddress(d.from.address) : displayDomain(domain);
      toast(verdictSentence(ts, verdict, sender, piles[d.dest]));
      return true;
    };
    /* THE CARD FILES WHAT IT SHOWS: no rule of this press reaches mail already
       filed elsewhere, and the INBOX letters the card listed move by id beside the decision, marked as
       its own (`pressRule`) so the next decision moves them too. A sheet
       press keeps its own past-mail answer, and a record from before the field the server's default. */
    const card = d.inboxIds !== undefined && (confirmed !== undefined || d.applyRetro === undefined);
    const retroOf = card ? false : d.applyRetro;
    const own = senderKey(d.from.address);
    const stillInInbox = (m: string): boolean => {
      const x = engine.read().get<EngineMessage>("message", m);
      if (x?.folder !== "INBOX" || x.placeDecided === true) return false;
      // Another sender's letter whose own decision is in flight here is that decision's to file.
      if (confirmed !== undefined && mirrorAccount !== null && x.accountId !== mirrorAccount) return false;
      const key = senderKey(x.from.address);
      return (
        key === own ||
        ((confirmed === undefined ||
          (d.scope === "domain" && domainOfAddress(key) === domainOfAddress(own))) &&
          !decidedHere(x.from.address, d.id))
      );
    };
    // An Ohbox decision files them where they are: they are already there, and nothing moves.
    const cardTo = FOLDER_OF_VIEW[d.dest as ScreenDest];
    const cardFiled = card ? [...new Set(d.inboxIds ?? [])].filter(stillInInbox) : [];
    const id =
      confirmed !== undefined && derived
        ? confirmed.includes(d.id)
          ? d.id
          : (confirmed[0] ?? cardFiled[0])
        : d.id;
    if (id === undefined || (confirmed !== undefined && !confirmed.length && !cardFiled.length)) {
      return skipped("empty");
    }
    const cardMoves: Array<Extract<EngineMutation, { kind: "move" }>> =
      cardTo === FOLDER_OF_VIEW.ohbox
        ? []
        : cardFiled.map((m) => ({
            kind: "move" as const,
            messageId: m,
            folder: cardTo,
            from: FOLDER_OF_VIEW.ohbox,
            pressRule: true as const,
          }));
    /* A SHEET PRESS'S LETTER OUTSIDE THE BAG, while it is still where it was pressed: marked as the
       press's (`pressRule`), which writes the sender's rule through the decision. */
    const seedMoves: Array<Extract<EngineMutation, { kind: "move" }>> = (d.seed ? [d.seed] : [])
      .filter((x) => {
        const m = engine.read().get<EngineMessage>("message", x.id);
        return m !== undefined && (x.from === null || m.folder === x.from);
      })
      .map((x) => ({
        kind: "move" as const,
        messageId: x.id,
        folder: x.folder as Folder,
        ...(x.from !== null ? { from: x.from as Folder } : {}),
        pressRule: true as const,
      }));

    // Where is the representative, actually? Read the RAW mirror. The queue
    // is built from the projected reader, in which an active-undecided
    // sender's INBOX mail is PRESENTED in the Screener — a `screener_decide`
    // on such a rep is a no-op that claims success (#116):
    // `derivedScreenerEffects` returns nothing for a rep not physically in
    // `ohmail/Screener`, `Engine.mutate` rolls back without sending, and
    // the wire would 404 it anyway. So this branch reads `engine.read()`,
    // never the projected reader — that reader would report the INBOX rep
    // as gate-physical, the dangerous branch. A fixture (non-derived) row
    // always takes the decide path: served in-process, never a socket.
    const rawRep = engine.read().get<EngineMessage>("message", id);
    // A representative only the store holds is at the gate by the store's own word: the page
    // lists only held mail, and the server resolves the id the decide carries.
    const gatePhysical = atTheGate(id, derived);
    const onwardKey =
      rawRep == null && !screenerWaitingNames(engine.read(), id) && onwardIds.current.has(id)
        ? senderKey(d.from.address)
        : null;

    if (gatePhysical) {
      // Gate-physical: the decide, exactly as before. Spam must ride the NO
      // branch on a derived row — `yes` is the verb that ADMITS a sender,
      // and the server refuses `{decision:"yes", dest:"ohmail/Quarantine"}`
      // outright (400); the old "yes unless screened" mapping filed spam
      // into the Ohbox on a live account. Fixture rows keep the demo's own
      // semantics (spam rides `yes`, materialising held mail straight into
      // Quarantine) — that pairing is the one shape the server would refuse,
      // and it cannot reach it: fixture rows exist only under
      // `FixturesAdapter`, in-process, never a socket.
      const decision: "yes" | "no" = d.dest === "screened" || (derived && d.dest === "spam") ? "no" : "yes";
      // The destination rides the decide on BOTH branches, so the server files where the
      // user pressed on all five; nothing is composed on top but "&read", which is a flag below.
      //
      // ── THE RESULT IS INSPECTED, AND IT USED TO BE THROWN AWAY ──────────────────────────────
      //
      // This was `void engine.mutate(…)`. See {@link ScreenerState.refused} for what that cost:
      // a refusal rolled the overlay back and the sender reappeared as though undecided, with no
      // error anywhere. `queued` is deliberately NOT a refusal — the mutation is on the retry queue
      // with its Idempotency-Key and the user's intent still stands, which is the one status where
      // the row staying gone is the truthful answer.
      if (onwardKey !== null) s.sentOnward.set(onwardKey, { settledAsk: null });
      /* A WHOLE DOMAIN FROM THIS ROW TAKES THE ROW'S OWN SENDER ALONG, "ask me again" on them included, once the
         decision stands. The decide names a letter and never says whose row it was, so the server leaves the rule. */
      const ownRule = () =>
        pressedAddressWrites(
          releaseWindow?.planOver?.current?.(engine.read()) ?? rulesList(engine.read()),
          { scope: d.scope, address: d.from.address },
          FOLDER_OF_VIEW[d.dest],
          retroOf ?? true,
        );
      const settleOnward = (kept: boolean) => {
        if (onwardKey === null) return;
        const ask = screenerWaitingOf(engine.read())?.page.ask ?? -1;
        for (const [k, v] of s.sentOnward)
          if (v.settledAsk !== null && v.settledAsk < ask) s.sentOnward.delete(k);
        if (kept) s.sentOnward.set(onwardKey, { settledAsk: ask });
        else s.sentOnward.delete(onwardKey);
        bump();
      };
      void sendOnce(
        {
          kind: "screener_decide",
          senderId: id,
          ...(id === d.id && d.alwaysFrom ? { alwaysFrom: d.alwaysFrom } : {}),
          ...(id === d.id && d.shownSuggestionId ? { shownSuggestionId: d.shownSuggestionId } : {}),
          decision,
          dest: d.dest as ScreenDest,
          ...(decision === "yes" ? { read: d.read } : {}),
          scope: d.scope,

          ...(retroOf !== undefined ? { applyRetro: retroOf } : {}),
          ...(confirmed !== undefined ? { confirmedIds: confirmed } : {}),
          ...(confirmed !== undefined || d.unsubscribeIds !== undefined
            ? {
                unsubscribeIds: (d.unsubscribeIds ?? []).filter(
                  (id) => confirmed === undefined || confirmed.includes(id),
                ),
              }
            : {}),
        },
        kept.key,
      ).then(
        (res) => {
          if (leftToNext()) return;
          if (res.status === "rolled_back" || res.status === "superseded") forgetDecision?.();
          if (!mayDispatch()) return void done();
          // A wait keeps the sender out as an answer does: the decision still stands.
          settleOnward(pressVerdict(res).kind !== "refused");
          if (res.unsubscribesLeft && mayReport()) {
            explained = true;
            sayUnsubscribesLeft(res.unsubscribesLeft, d.dest, sentAt);
          }
          if (res.status === "rolled_back") {
            done();
            refuse(d, res.error);
            return;
          }
          // The card's INBOX letters and the sheet's letter, by id, once the decision stands: refused
          // or replaced, none moves. The record goes when the engine has every one of them on its own disk.
          const onDisk: Promise<void>[] = [];
          const moves =
            res.status === "superseded"
              ? []
              : [...cardMoves, ...seedMoves, ...ownRule()].map((m) => {
                  let durable = (): void => {};
                  onDisk.push(
                    new Promise((ok) => {
                      durable = ok;
                    }),
                  );
                  const move = engine.mutate(m, { onDurable: durable });
                  move.then(durable, durable);
                  return move;
                });
          if (moves.length === 0) done();
          else void Promise.all(onDisk).then(done);
          /* The organizer took it, and will carry it out later. `pendingWith`
           * is present only where the server queued the decision instead of
           * applying it: nothing moved, no rule written, the mail still in
           * the Screener folder. Recording it here is what stops the sender
           * coming back — without it the press undoes itself ON THE CONFIRM:
           * the engine drops the overlay on success, the authoritative delta
           * carries no move (there was none), and the projection offers the
           * same sender again with nothing saying why. The mark is on the
           * ADDRESS because the overlay's row id is gone by then. */
          if (res.pendingWith) {
            if (mayReport()) markQueued(d, res.pendingWith.name);
          } else if (res.status === "confirmed") {
            if (isRelayShare(d.from.address, d.from.name, rawRep?.subject, rawRep?.snippet)) return;
            if (mayReport()) engine.fileHeldDecisions(heldFiling);
            if (moves.length === 0) explainDecision(retroOf ?? true);
            else
              void Promise.allSettled(moves).then((answers) => {
                if (
                  answers.every(
                    (answer) => answer.status === "fulfilled" && answer.value.status === "confirmed",
                  )
                ) {
                  explainDecision(retroOf ?? true);
                }
              });
          }
        },
        () => {
          if (leftToNext()) return;
          done();
          forgetDecision?.();
          settleOnward(false);
          refuse(d);
        },
      );
    } else {
      // Past the gate: a rule, not a decide (#116). The sender's mail is
      // physically in the INBOX, presented in the Screener because they are
      // active and undecided — the decide cannot touch it, so a screen-IN
      // takes the sender sheet's own ladder: `rule_create` (destination
      // INBOX for an Ohbox decision). A card press asks no past-mail
      // answer and moves the INBOX letters it showed by id.
      // Fed from the RAW-reader `senderScreening`, and the mutations are
      // AWAITED so the toast is the one the server earned — never the
      // unawaited "Ruled" over nothing this bug was.
      const over = releaseWindow?.planOver?.current?.(engine.read());
      const sender = senderScreening(engine.read(), id, undefined, undefined, over);
      if (sender) {
        const dest = d.dest;
        const plan = planScreeningChange(
          sender,
          dest,
          d.scope,
          true,
          retroOf,
          confirmed !== undefined ? "leave" : "decide",
        );
        // The toast's subject, not the rule's — the rule was already written from `plan`.
        const who = d.scope === "domain" ? displayDomain(sender.domain) : displayAddress(sender.address);
        const place = text.places[dest] ?? dest;
        // THE COUNT IS WHAT THE LIST GAINED, never `plan.moved`: the rule re-presents their INBOX mail
        // with no move at all, so a count of the moves said fewer than the Ohbox gained.
        const subject = sender.scopes[d.scope].messages;
        const before = shownAt(subject, dest);
        let refused: Parameters<typeof organizerRefusalOf>[0] = undefined;
        const heldBy: { current: { name: string | null } | null } = { current: null };
        let filed = false;
        // A card press moves the INBOX letters it showed, a sheet press its own letter; a sheet's
        // backlog is the server pass's. Beside a decide they wait for its answer.
        void dispatchScreeningChange(
          plan,
          [...cardMoves, ...seedMoves],
          async (m) => {
            if (!mayDispatch() || leftToNext()) return { status: "superseded" };
            const press = over ? outrankCoveringDomains(over, m) : m;
            const said: EngineMutation =
              press.kind === "rule_create"
                ? {
                    ...press,
                    screenerMessageId: id,
                    ...(d.shownSuggestionId ? { shownSuggestionId: d.shownSuggestionId } : {}),
                  }
                : press;
            // The first that decides about the sender is the decision; what follows files letters.
            const first =
              !filed &&
              (said.kind === "rule_create" || said.kind === "rule_update" || said.kind === "screener_decide");
            if (first) filed = true;
            const r = await (first ? sendOnce(said, kept.key) : engine.mutate(said));
            if (r.status === "rolled_back" && refused === undefined) refused = r.error;
            if (r.status === "confirmed" && r.pendingWith) {
              heldBy.current = r.pendingWith;
              return { ...r, status: "awaiting_organizer" as const };
            }
            return r;
          },
          card ? cardFiled.length : seedMoves.length,
          card || plan.ruleState === "promoted",
        ).then(
          (key) => {
            if (leftToNext()) return;
            done();
            // Replaced by a newer press about this sender: that press says the sentence.
            if (
              key === null ||
              key === "toastOwnAddress" ||
              key === "toastDecideRefused" ||
              key === "toastRuleFailed"
            )
              forgetDecision?.();
            if (key === null) return;
            if (key === "toastRuleOrganizer" && heldBy.current) {
              if (!mayReport()) return;
              const { name } = heldBy.current;
              markQueued(d, name);
              if (!d.quiet) toast(name ? t("pendingDecided", { name }) : t("pendingDecidedUnknown"));
              return;
            }
            // THE SENTENCE IS UNCHANGED — `toastRuleFailed` says "… moved, but the rule couldn't be
            // made. Future mail is unchanged.", which is strictly more informative than a generic
            // refusal and is true: the mail moved, only the rule was lost. What was missing is the
            // MARK. If nothing moved (a screen-in for a sender whose mail is already in the INBOX
            // plans no `move` at all) the sender comes back into the queue, and it used to come back
            // looking untouched while the only record faded with the toast.
            if (key === "toastRuleFailed") markRefused(id);
            if (
              key === "toastRuled" ||
              key === "toastRetargeted" ||
              key === "toastRuledMoved" ||
              key === "toastRuledFuture"
            ) {
              if (mayReport()) engine.fileHeldDecisions(heldFiling);
              if (explainDecision(plan.retro)) return;
            }
            if (DONE_KEYS.has(key) && !prompt()) return;
            const why = key === "toastRuleFailed" ? whyOf(refused) : null;
            toast(
              ts(key, { sender: who, place, count: pressGained(before, shownAt(subject, dest)) }) +
                (why ? ` ${why}` : ""),
            );
          },
          () => {
            done();
            forgetDecision?.();
            refuse(d);
          },
        );
      } else {
        // The representative is gone from the mirror — and this branch was
        // EMPTY. `senderScreening` answers null exactly when `reader.get("message", id)` finds nothing; this runs up to
        // `COMMIT_MS` after the press, so a drain or eviction in between is
        // enough. With no `else` it dispatched NOTHING — no mutation, no
        // toast, the row back on the next render — the one completely
        // silent failure of the three. The intent is disarmed here, a
        // judgement: the boot replay never presents an intent whose rep the
        // mirror cannot see, so reaching here means the mirror has looked
        // and the message is not there — holding the decision would be a
        // retry loop with no terminating condition but the TTL.
        return skipped("empty");
      }
    }

    // "&read" is a flag, not a folder, so neither branch can clobber it: a
    // Yes files the sender's mail already-seen via the same `PATCH
    // /messages` batch the Ohbox uses (derived rows only; clamped away for
    // the demoting piles). This is the one deliberate `void engine.mutate`
    // left in this file: the DECISION has already landed by the time this
    // runs — only the seen flag on now-filed mail can be lost, and calling
    // `refuse` for it would falsely state the decision failed, aimed at a
    // row no longer in the queue. The real consequence — some filed mail
    // stays bold in the Ohbox — is visible where it happened and undone by
    // reading it. Unwatched on purpose, which is what this comment is for.
    if (derived && d.read) {
      for (let i = 0; i < heldIds.length; i += MARK_SEEN_MAX) {
        void engine.mutate({
          kind: "mark_seen",
          messageIds: heldIds.slice(i, i + MARK_SEEN_MAX),
          unread: false,
        });
      }
    }
    return true;
  };

  /**
   * Take back one ARMED decision. `true` when there was one. The group's Undo and the waiting queue's own Undo both
   * cancel through this one door, so a decision-kind hold is taken back exactly as the queue's is. The memory goes
   * first and the disk after: a storage that refuses says so at once, and that ends every window still open here
   * ({@link flush}). What was taken back is not among them. `whole`: its press leaves the disk with all its rows.
   */
  const cancelPending = (id: string, whole = false): boolean => {
    const entry = s.pending.get(id);
    if (!entry) return false;
    clearTimeout(entry.commitTimer);
    clearTimeout(entry.outTimer);
    s.pending.delete(id);
    s.out.delete(id);
    if (whole) return true;
    if (entry.alone) journal.current?.cancel(entry.press);
    else journal.current?.handOff(entry.press, id);
    return true;
  };

  /** The whole press off the disk; rows of it that have not left the list yet are nobody's any more. */
  const dropPress = (press: string): void => {
    for (const [key, row] of s.staged) if (row.press === press) s.staged.delete(key);
    journal.current?.cancel(press);
  };

  const undo = (ids: string[], press?: string) => {
    let restored = 0;
    s.pressedAt = Date.now();
    for (const id of ids) if (cancelPending(id, press !== undefined)) restored++;
    if (press !== undefined) dropPress(press);
    // NOTHING RESTORED IS NOT AN UNDO, so it does not get the undo sentence. Every id
    // had already committed (or was never pending), the mutation is dispatched, and
    // `toastUndone` at `count: 0` said "Undone — 0 waiting again." to a person who had just
    // pressed the button precisely to find out. Reachable long after the capsule fades,
    // because the button outlives it — see UNDO_MS.
    if (restored === 0) {
      toast(t("toastUndoExpired"));
      return;
    }
    bump();
    toast(t("toastUndone", { count: restored }));
  };

  const decisionMessage = (
    sender: ScreenerSenderDTO,
    dest: DecisionDestination,
    opts: DecideOptions,
    read: boolean,
    pending: boolean,
  ): string => {
    const target = scopeText(sender, opts.scope);
    const claimsAlone =
      DECISION_QUIET.has(dest) && opts.scope === "sender" && sender.checked?.claimsOnly === true;
    if (claimsAlone)
      return t(pending ? "toastListClaimsAfterUndo" : "toastListClaims", {
        dest,
        target,
        brand: sender.checked!.brand,
      });
    if (pending) return t("toastFilingAfterUndo", { dest: piles[dest] });
    /**
     * The unsubscribe sentence, on the two demoting toasts only. `screened` and `spam` are the
     * whole of the endpoint's `no`, which is the whole of what arms the pass
     * (`screener-service.ts` calls `unsubscribe.onScreenOut` on `decision === "no"` and narrows
     * to the two reject folders itself). The three mail destinations are a KEEP and must never
     * carry this sentence — claiming it there would be false as well as alarming. Passed as an
     * ICU `select` argument rather than two message keys, so the German catalogue cannot end up
     * with the two halves of one sentence in different orders.
     */
    const claim = opts.unsubscribeIds?.length ? unsubClaimOf(sender, opts.scope) : "none";
    const unsub = claim === "none" ? "none" : claim === "sends" ? "sent" : "maysent";
    return dest === "screened"
      ? t("toastScreened", { target, read: read ? "true" : "false", unsub })
      : dest === "spam"
        ? t("toastSpam", { target: displayAddress(sender.from.address), unsub })
        : opts.scope === "domain" || sender.checked?.claimsOnly || read
          ? t("toastFiledRule", { dest: piles[dest], read: read ? "true" : "false", target })
          : t("toastFiled", { dest: piles[dest] });
  };

  /**
   * THE PENDING ENTRY of a decision press — the construction `decide` used to inline, kept whole
   * beside the timers it arms so the entry reads in one place.
   */
  const pendingEntryOf = (
    sender: ScreenerSenderDTO,
    confirmed: Set<string> | null,
    dest: DecisionDestination,
    read: boolean,
    opts: DecideOptions,
    relay: boolean,
    inspectedIds: readonly string[] | undefined,
  ): PendingEntry => ({
    sender:
      confirmed === null
        ? sender
        : { ...sender, held: sender.held.filter((letter) => confirmed.has(letter.id)) },
    dest,
    read,
    scope: opts.scope,
    quiet: opts.quiet === true,
    ...(relay && opts.alwaysFrom ? { alwaysFrom: opts.alwaysFrom } : {}),
    ...(opts.applyRetro !== undefined ? { applyRetro: opts.applyRetro } : {}),
    ...(inspectedIds !== undefined
      ? {
          confirmedIds: confirmedAtGate(
            inspectedIds,
            sender.from.address,
            opts.scope,
            sender.derived === true,
          ),
          inboxIds: reachOf(sender, opts.scope).inboxIds.filter((letterId) => confirmed?.has(letterId)),
        }
      : {}),
    ...(opts.seedMove ? { seedMove: opts.seedMove } : {}),
    at: Date.now(),
    press: "",
    key: newId(),
  });

  /** Its row leaves the list and its Undo runs out, both from now. */
  const startTimers = (id: string, entry: PendingEntry): void => {
    entry.outTimer = setTimeout(() => {
      s.out.delete(id);
      bump();
    }, OUT_MS);
    entry.commitTimer = setTimeout(() => commit(id), COMMIT_MS);
  };

  /** A decision made ready and not yet anywhere: what the press says, for the sender it was made on. */
  interface Ready {
    readonly sender: ScreenerSenderDTO;
    readonly opts: DecideOptions;
    readonly relay: boolean;
    readonly entry: PendingEntry;
  }

  const readyOf = (row: ScreenerSenderDTO, dest: DecisionDestination, options: DecideOptions): Ready => {
    const { sender, opts, relay } = decisionTarget(row, options);
    // A demotion keeps the read state of the mail it files.
    const read = opts.read && !DECISION_QUIET.has(dest);
    // A manual Spam press files the waiting mail in view at the press, as Apply All does.
    // An explicit past-mail or outside-card choice still belongs to the sender sheet.
    const inspectedIds = decisionIds(sender, dest, opts, () =>
      waitingInScope(sender, opts.scope).flatMap(heldMessageIds),
    );
    const confirmed = inspectedIds === undefined ? null : new Set(inspectedIds);
    return {
      sender,
      opts,
      relay,
      entry: pendingEntryOf(sender, confirmed, dest, read, opts, relay, inspectedIds),
    };
  };

  /**
   * One press on disk, whole and synchronously, ahead of the toast, the render and every timer. From here to the engine
   * it is the only record of a consent decision the person was told is done: Undo removes it, and a tab closed inside
   * the window leaves it to the next one. A storage that is known to refuse is not asked.
   */
  const armPress = (ready: readonly Ready[]): DurableWrite => {
    // A writable page journal alone cannot vouch for a mirror or native keeper that already refused a write.
    if (storageHasFailed() || journal.current === null) return "lost";
    const { press, written } = journal.current.arm(
      ready.map(({ sender, entry }): PressRow => ({ key: entry.key, intent: intentOf(sender.id, entry) })),
    );
    // Without a record there is no press to take back, or to leave to the next tab.
    if (written === "stored")
      for (const { entry } of ready)
        Object.assign(entry, { press }, ready.length === 1 ? { alone: true } : {});
    return written;
  };

  /**
   * A record for a press that did nothing for its sender — the sender already had a decision of
   * its own in flight, so this press was redundant. A press over several senders still owes every
   * one of them an answer or it waits for ever; the record is inert — nothing held, nothing sent,
   * no way back — and carries no sentence, so a report neither counts nor speaks of it.
   */
  const keptRedundant = (sender: ScreenerSenderDTO): KeptReleaseRecord => ({
    sender,
    held: null,
    sent: [],
    inverses: [],
    ruleInverses: [],
    pin: null,
    status: "done",
    sentence: null,
  });

  /** The record of a decision the wire would not take: nothing held, nothing sent, nothing owed
   *  back — dispatchDecision has already marked the refusal, and a press over several senders
   *  still owes this one an answer, and the honest one is "refused". */
  const keptRefused = (sender: ScreenerSenderDTO): KeptReleaseRecord => ({
    sender,
    held: null,
    sent: [],
    inverses: [],
    ruleInverses: [],
    pin: null,
    status: "refused",
    sentence: null,
  });

  /**
   * The record of a decision that was armed — or sent at the press — and it names the entry this
   * press's own Undo takes back, or says there is none. A refusal at the commit that follows the
   * Undo window is still said with a collector in hand: the commit and its refuse() hold no
   * collector — quiet is the bulk's flag, not this one — so the toast is the person's only account
   * of a decision the wire would not take.
   */
  const keptDecided = (
    sender: ScreenerSenderDTO,
    holds: boolean,
    id: string,
    sentence: string | null,
  ): KeptReleaseRecord => ({
    sender,
    held: holds ? { kind: "decision", id } : null,
    sent: [],
    inverses: [],
    ruleInverses: [],
    pin: null,
    status: "done",
    sentence,
  });

  const decide = (
    row: ScreenerSenderDTO,
    dest: DecisionDestination,
    options: DecideOptions,
    collect?: KeptReleaseCollector,
    /** A bulk made its rows ready and wrote them down together. */
    staged?: { readonly ready: Ready; readonly written: DurableWrite },
  ) => {
    const { sender, opts, relay } = staged?.ready ?? decisionTarget(row, options);
    const id = sender.id;
    if (s.pending.has(id)) {
      if (collect !== undefined) collect(keptRedundant(sender));
      return false;
    }
    // THE SENDER, NOT ONLY THE ROW. A newer arrival re-mints a pending sender under a new
    // representative id, and a press on that row inside the undo window would be two decisions
    // for one sender. The derivation already hides the re-mint (`pendingKeys`); this is the belt
    // for a path that holds a stale row — the bulk's timers, a queued keypress.
    for (const e of s.pending.values()) {
      if (senderKey(e.sender.from.address) === senderKey(sender.from.address)) {
        if (collect !== undefined) collect(keptRedundant(sender));
        return false;
      }
    }
    // A FRESH ATTEMPT CLEARS THE OLD REFUSAL. The note answers "your last decision about this row
    // did not land"; leaving it on a row the reader has just decided again would make it say that
    // about the new one before the wire has been asked. See {@link ScreenerState.refused}.
    s.refused.delete(id);
    const ready = staged?.ready ?? readyOf(row, dest, options);
    const { entry } = ready;
    const { read } = entry;
    const written = staged?.written ?? armPress([ready]);
    /* THE LATER WORD COUNTS: a bulk that has this sender still to come loses it, on disk as well, or the next tab
       would carry out the two of them. */
    const key = senderKey(sender.from.address);
    const earlier = staged ? undefined : s.staged.get(key);
    if (earlier) {
      s.staged.delete(key);
      journal.current?.handOff(earlier.press, earlier.id);
    }
    /**
     * A REFUSED JAR TAKES THE UNDO AWAY, NOT THE DECISION.
     *
     * The window is only reversible because nothing has been sent yet, and what made it safe to
     * postpone was the record above. With no record, a tab closed inside the window loses a
     * decision the toast has already reported — the whole defect this journal closes, arriving
     * through a private window instead of through a crash. So the decision is sent at once and
     * the sentence says the undo is not on offer; `commit`'s own tail, minus the timers.
     */
    if (opts.picked && written !== "stored") {
      opts.picked.unsaved();
      return false;
    }
    // Confirmed card requests send at the press. The reader and a selection hold theirs until Undo expires.
    const defers = opts.quick !== undefined || opts.picked !== undefined;
    const holds = written === "stored" && (!opts.unsubscribeIds?.length || defers);
    if (holds && defers && opts.unsubscribeIds?.length) entry.deferredUnsubscribeIds = opts.unsubscribeIds;
    /* A collector in hand says nothing of its own: the sentence and the offer belong to the press
       that raised it, once, over the whole batch — the entry or the dispatch still happens. */
    const said = relay
      ? t(holds && opts.reportPending ? "toastSharingPending" : "toastSharing", { dest: piles[dest] })
      : opts.quick
        ? entry.deferredUnsubscribeIds?.length
          ? opts.quick.withUnsubscribe
          : opts.quick.sentence
        : decisionMessage(sender, dest, opts, read, holds && opts.reportPending === true);
    const message = opts.quiet || collect !== undefined ? null : said;
    if (holds) {
      s.pending.set(id, entry);
      s.pressedAt = entry.at;
      s.out.add(id);
      startTimers(id, entry);
    } else {
      if (dest === "spam" && entry.sender.derived && entry.sender.held.length)
        s.pins = [entry.sender, ...s.pins];
      s.overrides.delete(id);
      const dispatched = dispatchDecision(
        {
          ...intentOf(id, entry),
          ...(!opts.quick && opts.unsubscribeIds !== undefined
            ? { unsubscribeIds: [...opts.unsubscribeIds] }
            : {}),
        },
        entry,
      );
      if (!dispatched) {
        // The wire would not take the decision; dispatchDecision has already marked the refusal.
        if (collect !== undefined) collect(keptRefused(sender));
        return false;
      }
    }
    bump();
    opts.quick?.advance?.();
    if (message === null) {
      if (collect !== undefined) collect(keptDecided(sender, holds, id, opts.quiet ? null : said));
      return true;
    }
    if (!holds) {
      toast(written === "stored" ? message : `${message} ${tSession("noUndoHere")}`);
      return true;
    }
    offerDecisionUndo(entry, message, t("toastUndo"), toast, () => {
      undo([id]);
      opts.quick?.restore?.();
    });
    return true;
  };

  const withSuggestion = (x: ScreenerSenderDTO): ScreenerSenderDTO => joinSuggestion(x, suggestions);

  const overrides = [...segments.screenedOut, ...segments.spam].filter((x) => s.overrides.has(x.id));
  const overriddenCount = overrides.length;
  const waiting = useMemo(() => {
    return [...segments.waiting, ...onwardRows, ...overrides].map(withSuggestion);
  }, [segments, onwardRows, version, s.overrides.size, suggestions]);
  const waitingNow = useRef(waiting);
  waitingNow.current = waiting;
  useLayoutEffect(() => {
    for (const [id, entry] of s.pending) {
      if (entry.confirmedIds === undefined) continue;
      const gate = confirmedAtGate(
        entry.confirmedIds,
        entry.sender.from.address,
        entry.scope,
        entry.sender.derived === true,
      );
      const inbox = (entry.inboxIds ?? []).filter((id) => {
        const letter = engine.read().get<EngineMessage>("message", id);
        return letter?.folder === "INBOX" && letter.placeDecided !== true;
      });
      if (gate.length === entry.confirmedIds.length && inbox.length === entry.inboxIds?.length) continue;
      entry.confirmedIds = gate;
      entry.inboxIds = inbox;
      journal.current?.replace(entry.press, { key: entry.key, intent: intentOf(id, entry) });
    }
  });
  onwardIds.current = new Set(onwardLive.rows.map((r) => r.messageId));

  /**
   * DECIDED HERE, NOT CARRIED OUT YET — this session's presses over the server's own record.
   *
   * Merged rather than concatenated, and this session wins a tie: the server's copy is a poll
   * behind, so a sender pressed a moment ago is in one list and stale in the other, and showing
   * both would list one decision twice. The server's copy is what survives a reload; this
   * session's is what makes the press feel like it happened.
   */
  const pendingByKey = new Map<string, PendingDecision>();
  for (const p of outstanding) pendingByKey.set(senderKey(p.subject), p);
  for (const [k, p] of s.queued) pendingByKey.set(k, p);
  const pendingDecisions = [...pendingByKey.values()].sort(
    (a, b) => Date.parse(b.decidedAt) - Date.parse(a.decidedAt),
  );

  /* WHICH DECISION, IF ANY, COVERS THIS SENDER. Matched on the address, and on the DOMAIN for a
     domain-scope decision: deciding a whole domain and then being asked about the next sender at
     that domain is the same question twice. */
  const decisionFor = (address: string): PendingDecision | undefined => {
    const direct = pendingByKey.get(senderKey(address));
    if (direct) return direct;
    const at = address.lastIndexOf("@");
    if (at < 0) return undefined;
    const domain = pendingByKey.get(senderKey(address.slice(at + 1)));
    return domain?.scope === "domain" ? domain : undefined;
  };
  /* AN OUTSTANDING DECISION TAKES THE SENDER OUT OF THE QUEUE AND KEEPS THEM OUT. Their mail is
     still in the Screener folder — only the organizer moves mail — so the projection goes on
     offering them, and without this the press would appear to work and then undo itself on the
     next drain.

     A REFUSED ONE DOES NOT, and that inversion is the whole of what the third state changed here.
     The organizer answered no: nothing was filed, no rule was written, and the question is open
     again — so the sender belongs back in the queue where it can be answered a second time. The
     entry survives to say what happened, beside them, and not to hide them. */
  const outstandingFor = (address: string): PendingDecision | undefined => {
    const d = decisionFor(address);
    return d === undefined || d.state === "refused" ? undefined : d;
  };
  const notDecided = (x: ScreenerSenderDTO): boolean => outstandingFor(x.from.address) === undefined;

  /* A SENDER ANOTHER TAB IS DECIDING IS NOT THIS TAB'S TO DECIDE: offering the row here would put one sender in two
     presses. Withheld exactly as this tab's own pending rows are, and back the moment that press leaves the disk:
     filed (the projection drops the sender) or taken back (undecided again). See `press-journal.ts`. */
  const elsewhereKeys = new Set((journal.current?.elsewhere() ?? []).map((from) => senderKey(from.address)));
  /* Declared here because the derivation below reads it; filled when a press is taken over, drained by the effect
     further down, whose docblocks carry the whole contract. */
  const inherited = useRef<InheritedRow[]>([]);
  /* THE PENDING HIDE IS KEYED BY THE SENDER, never by the row id it was pressed under. A derived
     row's id is the sender's NEWEST held message, so a message arriving inside the undo window
     re-minted the same sender under an id `s.pending` never named — the row was back on screen
     while its decision was in flight, and pressing it would have been two decisions for one
     sender. The pressed row itself still renders while exiting (`s.out` holds its id); the
     re-mint has no `out` entry, so it stays hidden until the decision settles either way. */
  const pendingKeys = new Set([...s.pending.values()].map((e) => senderKey(e.sender.from.address)));
  /* AND SO IS AN INHERITED DECISION'S: its sender is out of the derivation from the moment the press is taken over,
     BEFORE it can be dispatched, or a decided sender would stand undecided for as long as the mirror takes to name it. */
  const inheritedKeys = new Set(inherited.current.map((r) => senderKey(r.intent.from.address)));
  /* A later page's sender stays out until a first page asked after its decision's answer lands. */
  const sentKeys = new Set(
    [...s.sentOnward].filter(([, v]) => v.settledAsk === null || firstAsk <= v.settledAsk).map(([k]) => k),
  );
  const senderHeld = (x: ScreenerSenderDTO): boolean => {
    const k = senderKey(x.from.address);
    return pendingKeys.has(k) || inheritedKeys.has(k) || elsewhereKeys.has(k) || sentKeys.has(k);
  };
  const visibleWaiting = waiting.filter((x) => (!senderHeld(x) || s.out.has(x.id)) && notDecided(x));
  const undecided = waiting.filter((x) => !senderHeld(x) && notDecided(x));
  /**
   * THE DECIDED SENDERS, AS ROWS — the same rows the queue would have shown, on the other side of the line. Built
   * from `waiting` rather than from the decisions alone, and that is what makes them REAL rows: the mail has not
   * moved (only the organizer moves mail), so every one of these senders is still in the mirror with their subject,
   * their time and their held bag. A list rebuilt from the decision records would carry an address and nothing else,
   * and would have to invent the rest or show less than the row above it. They are out of {@link waiting} and not
   * finished, which is a third state this queue has never had. Leaving them in would ask the same question twice;
   * dropping them silently would make a press look like nothing happened.
   */
  const decided = waiting.flatMap((x) => {
    const p = outstandingFor(x.from.address);
    return p === undefined ? [] : [{ sender: x, decision: p }];
  });
  /**
   * SENDERS THE ORGANIZER REFUSED — still in the queue, with the reason beside them.
   *
   * Not a separate list on screen and not a separate state of the queue: these are ordinary
   * waiting rows that carry one more fact. What makes them worth naming here is that the fact
   * would otherwise be invisible — the press happened, the sender left the queue, the organizer
   * said no, and the sender came back looking exactly as they did before anybody pressed.
   */
  const notApplied = waiting.flatMap((x) => {
    const p = decisionFor(x.from.address);
    return p?.state === "refused" ? [{ sender: x, decision: p }] : [];
  });
  /* ONE COUNT FOR ONE QUEUE. From the store it is the store's own total, less the rows on screen
     this session holds out by name (pressed and in their undo window, decided in another tab);
     from the device it is the rows the window happened to hold, and the meta says so. */
  const shownKeys = new Set(waiting.map((x) => senderKey(x.from.address)));
  const sentAway = [...sentKeys].filter((k) => !shownKeys.has(k)).length;
  const waitingCount =
    segments.source === "store"
      ? Math.max(0, segments.waitingTotal + overriddenCount - (waiting.length - undecided.length) - sentAway)
      : undecided.length;
  // Counted over the SAME set the bulk would act on — including the `hold` exclusion, which is
  // why this predicate must stay a copy of `applyAll`'s and not merely of "has a suggestion".
  // A queue whose every suggestion is a `hold` offers no button at all, which is honest: there
  // is nothing to apply, and a button reading "Apply all (83)" that moved nothing would be the
  // inert-button lie `ScreenerView.tsx` already refuses.
  // Spam IS counted, because the press files it — see `applyAll`. It used to be excluded here to
  // match an exclusion there, and the two together are what left a queue of spam rows on screen
  // after a press that claimed to have applied every suggestion.
  // `acceptDestOf` — the ONE selector: a `noAnswer` row is not applyable and not counted.
  const suggestedRows = undecided.filter((x) => acceptDestOf(x) !== null);
  const suggestedCount = suggestedRows.length;
  /**
   * WHICH PILES the press would file into, deduped, in the surface's own reading order. Derived from `suggestedRows`
   * and not from a second filter, because the label and the number beside it have to describe one set. "Apply 5" over
   * rows that turn out to be three Reads and two Receipts is a control whose consequence a person cannot picture
   * before pressing it — they see a count, press, and find five senders filed into piles nobody named. The order is
   * DECLARED here rather than taken from the queue, so the label is stable: read off row order it would reshuffle
   * every time a suggestion landed, and a control whose text changes while you look at it reads as a different
   * control.
   */
  const suggestedDests = APPLY_PILE_ORDER.filter((d) => suggestedRows.some((x) => acceptDestOf(x) === d));
  /**
   * The buy list, from the SAME set and in the SAME order. Deduped on the normalised address
   * rather than trusted distinct: the queue is one row per sender, but a spam row pulled back to
   * Waiting by `notSpamToWaiting` joins this list too, and a batch naming one address twice
   * would reserve two of the user's 25 slots for one sender. The endpoint dedupes as well —
   * this is so the COUNT the confirmation shows is the count that gets bought.
   */

  /**
   * A sender the gate holds nothing for is not buyable. `gatePhysical: false` is a row whose representative is
   * physically in the INBOX, minted because the cutline PRESENTS the sender at the gate (#116). The row is decidable
   * — its commit routes past the gate as a rule — but `POST /screener/suggest` resolves senders through `heldRows`,
   * which requires `desired_folder = 'ohmail/Screener'`, so the server can only answer `skipped: not_held`, and
   * `toSkips` drops `not_held` by design (no chip to render for a sender not at the gate). The consequence was a loop
   * with no exit: every such sender was in every batch, refused every time, never acquired an `ai`, and auto-suggest
   * re-offered them on a timer, spending quoted slots on senders the endpoint had already declined. Filtering them
   * here is the whole fix: they keep their row and the manual decision that works, and stop being offered for sale.
   */

  /**
   * `!== false` and not `=== true` because a FIXTURE row carries no flag and the demo must keep its behaviour. The
   * server's `heldRows` is deliberately NOT widened: that is a wire contract, and widening it changes what the gate
   * means for every caller.
   */
  /**
   * `noAnswer` rows are IN the buy list: a sender the run could not answer for (the balance ran
   * out, the entitlement refused, the model faulted) has no answer, so the honest offer is the
   * buy button, not the resting "all suggested" sentence the old `ai == null` read produced —
   * seventeen unanswered rows once rested under "All 19 senders have a suggestion". Asking again
   * is also the remedy every skip reason names, and a re-ask of an unchanged representative is
   * served from the store at no charge, so the widened list cannot double-bill.
   */
  const unsuggestedSenders = [
    ...new Set(
      undecided
        .filter(
          (x) => x.derived === true && (x.ai == null || x.ai.noAnswer != null) && x.gatePhysical !== false,
        )
        .map((x) => senderKey(x.from.address)),
    ),
  ];
  /**
   * THE RE-ASK LIST — the same buyable set, on the other side of `ai == null`. Every filter above is repeated
   * deliberately rather than computed as "waiting minus unsuggested": `derived` and `gatePhysical` are facts about
   * whether the SERVER can speak for this sender at all, and they are as true of a sender who already has an answer
   * as of one who does not. A complement taken over the whole queue would put fixture rows and past-the-gate rows
   * into a batch the endpoint can only answer `not_held` for — the exact loop #116 removed from the buy list,
   * re-created on the re-ask path. `ai != null` and NOT `suggestedRows`' predicate: that set drops a plain
   * `screener`, because it is the one answer a bulk APPLY refuses to act on.
   */

  /**
   * A sender the model declined to place, or one a run could not answer for, is not un-re-askable — it is the case
   * with the most to gain from being asked again once their next mail arrives.
   */
  const suggestedSenders = [
    ...new Set(
      undecided
        /* `noAnswer == null`, the buy list's complement: an unanswered sender re-asks as a BUY
           (the two lists stay disjoint over one queue), while a hold — a real, paid answer — is
           re-askable here. */
        .filter(
          (x) => x.derived === true && x.ai != null && x.ai.noAnswer == null && x.gatePhysical !== false,
        )
        .map((x) => senderKey(x.from.address)),
    ),
  ];

  /**
   * `senderHeld` (inside `undecided`), not a per-id read: a bulk planned over a queue holding a pending sender's
   * re-minted row would walk it into a second decision for one sender. `undecided`, the set the counts are taken over:
   * also skips a sender another tab holds. Two rows can share one address: a confirmed sender is the row whose letters
   * were confirmed.
   */
  const rowsOfBulk = (only?: (x: ScreenerSenderDTO) => boolean, confirmed?: ConfirmedSenders) =>
    undecided.filter((x) => {
      if (!confirmed) return only?.(x) ?? true;
      const ids = confirmed.get(senderKey(x.from.address))?.ids;
      return ids?.some((id) => id === x.id || x.held.some((letter) => letter.id === id));
    });

  /** Committed in the steps they left in, so no one task carries the whole bulk's writes. */
  const commitInSteps = (ids: readonly string[], from = 0): void => {
    for (const id of ids.slice(from, from + BULK_CHUNK)) if (s.pending.has(id)) commit(id);
    if (from + BULK_CHUNK < ids.length) setTimeout(() => commitInSteps(ids, from + BULK_CHUNK), BULK_STEP_MS);
  };

  const sayWithUndo = (said: string, cut: () => void, signal: AbortSignal, duration?: number): void =>
    toast(said, { action: t("toastUndo"), duration, undo: true, onAction: cut, atOnce: cut, signal });

  /** The one Undo over a bulk whose rows have all left, and the commit behind it; answers how to stop that commit. */
  const offerBulkUndo = (
    ids: readonly string[],
    said: string,
    offer: AbortController,
    press: string,
  ): (() => void) => {
    for (const id of ids) s.pending.get(id)!.offer = offer;
    const timer = setTimeout(() => commitInSteps(ids), COMMIT_MS);
    const cut = () => {
      if (offer.signal.aborted) return;
      offer.abort();
      clearTimeout(timer);
      undo([...ids], press);
    };
    sayWithUndo(said, cut, offer.signal, UNDO_MS);
    return () => clearTimeout(timer);
  };

  /**
   * A READER is owed requests, not a filing — nothing moved here, the organizer owes the mail — and the Undo is when
   * those requests go. An organizer files now, and keeps its own sentence.
   */
  const bulkSaid = (summary: string, count: number, requests: number): string => {
    const said = role.mode === "pending" ? t("toastSendersQueued", { count }) : summary;
    return requests ? `${said} ${t("toastUnsubscribeLater", { count: requests })}` : said;
  };

  /**
   * THE PRESS IS THE WHOLE LIST, and it stands on disk whole before its first row moves: a tab closed while they leave
   * in steps loses none. One row for a sender, as `decide` takes them.
   */
  const rowsOfPress = (
    items: readonly ScreenerSenderDTO[],
    destOf: (x: ScreenerSenderDTO) => DecisionDestination,
    scopeOf: (x: ScreenerSenderDTO) => DecisionScope,
    confirmed?: ConfirmedSenders,
    unsaved?: () => void,
  ) => {
    const made = new Set<string>();
    return items.flatMap((item) => {
      const key = senderKey(item.from.address);
      if (made.has(key)) return [];
      made.add(key);
      const snapshot = confirmed?.get(key);
      const dest = snapshot?.dest ?? destOf(item);
      const options: DecideOptions = {
        read: snapshot?.read ?? false,
        scope: snapshot?.scope ?? scopeOf(item),
        quiet: true,
        ...(snapshot ? { confirmedIds: snapshot.ids, unsubscribeIds: snapshot.unsubscribeIds } : {}),
        ...(unsaved ? { picked: { unsaved } } : {}),
      };
      return [{ item, key, snapshot, dest, options, ready: readyOf(item, dest, options) }];
    });
  };

  const bulk = (
    destOf: (x: ScreenerSenderDTO) => DecisionDestination,
    scopeOf: (x: ScreenerSenderDTO) => DecisionScope,
    summary: (snaps: Array<{ id: string; dest: DecisionDestination; claim: UnsubscribeClaim }>) => string,
    /** Restricts the bulk to rows it can honestly speak for. Absent ⇒ every waiting row. */
    only?: (x: ScreenerSenderDTO) => boolean,
    confirmed?: ConfirmedSenders,
    picked = false,
  ) => {
    const items = rowsOfBulk(only, confirmed);
    if (!items.length || s.bulkBusy) return;
    s.bulkBusy = true;
    const total = items.length;
    // Published before the first timer: nothing else draws before the first `decide`, and the press says its size at once.
    s.applying = { done: 0, total };
    bump();
    const snaps: Array<{ id: string; dest: DecisionDestination; claim: UnsubscribeClaim }> = [];
    const applying = new AbortController();
    const offer = new AbortController();
    let keepFromCommit = () => {};
    let requests = 0;
    const rows = rowsOfPress(items, destOf, scopeOf, confirmed, picked ? unsaved : undefined);
    const written = armPress(rows.map(({ ready }) => ready));
    const press = rows[0]!.ready.entry.press;
    // What cannot be recorded is not staged either: a row still to come would be lost with the page.
    const sendsNow =
      !picked &&
      (written !== "stored" ||
        items.some((item) => confirmed?.get(senderKey(item.from.address))?.unsubscribeIds.length));
    let reversible = !sendsNow;
    for (const { key, ready } of rows) s.staged.set(key, { press, id: ready.sender.id });
    const apply = ({ item, key, snapshot, dest, options, ready }: (typeof rows)[number]) => {
      // Decided by a press of its own meanwhile: that one stands.
      if (s.staged.get(key)?.press !== press) return;
      s.staged.delete(key);
      if (!decide(item, dest, options, undefined, { ready, written })) {
        journal.current?.handOff(press, ready.sender.id);
        return;
      }
      // THE BULK COMMITS AS ONE, not on a timer per row: each commit is a write to the mirror, which re-derives the
      // whole window, and two hundred of them spread over a minute made the app stutter.
      const entry = s.pending.get(item.id);
      if (entry) clearTimeout(entry.commitTimer);
      else if (reversible) {
        reversible = false;
        applying.abort();
      }
      requests += entry?.deferredUnsubscribeIds?.length ?? 0;
      snaps.push({
        id: item.id,
        dest,
        claim: !picked && snapshot?.unsubscribeIds.length ? "may_send" : "none",
      });
    };
    const { per, steps, finishAfter } = bulkSteps(items.length, sendsNow);
    const timers: ReturnType<typeof setTimeout>[] = [];
    const endRun = () => {
      s.runs.delete(stop);
      s.bulkBusy = false;
      s.applying = null;
      applying.abort();
      bump();
    };
    const runStep = (k: number) => {
      for (const row of sendsNow ? rows : rows.slice(k * per, (k + 1) * per)) {
        apply(row);
        if (picked && !s.pickedRuns.has(unsaved)) return;
      }
      s.applying = { done: snaps.length, total };
      bump();
    };
    /* Decisions that cannot be kept are not made: the staged ones go back, the rest never leaves. */
    function unsaved() {
      if (!s.pickedRuns.delete(unsaved)) return;
      for (const timer of [finish, ...timers]) clearTimeout(timer);
      keepFromCommit();
      if (applying.signal.aborted) offer.abort();
      else endRun();
      for (const { id } of snaps) cancelPending(id, true);
      dropPress(press);
      bump();
      toast(t("toastPickedUnsaved"));
    }
    if (picked) s.pickedRuns.add(unsaved);
    if (sendsNow) runStep(0);
    else for (let k = 0; k < steps; k++) timers.push(setTimeout(() => runStep(k), k * BULK_STEP_MS));
    const stop = () => {
      for (const timer of [finish, ...timers]) clearTimeout(timer);
      s.pickedRuns.delete(unsaved);
      endRun();
    };
    s.runs.add(stop);
    const finish = setTimeout(() => {
      endRun();
      const ids = snaps.map(({ id }) => id);
      if (picked && storageHasFailed()) return unsaved();
      if (!reversible || !ids.length || storageHasFailed()) {
        s.pickedRuns.delete(unsaved);
        commitInSteps(ids);
        toast(summary(snaps));
        return;
      }
      offer.signal.addEventListener("abort", () => s.pickedRuns.delete(unsaved));
      keepFromCommit = offerBulkUndo(ids, bulkSaid(summary(snaps), ids.length, requests), offer, press);
    }, finishAfter);
    if (!sendsNow) {
      const cut = () => {
        if (applying.signal.aborted) return;
        stop();
        const ids = snaps.filter(({ id }) => s.pending.has(id)).map(({ id }) => id);
        if (ids.length) undo(ids, press);
        else dropPress(press);
      };
      sayWithUndo(t("toastBulkApplying"), cut, applying.signal);
    }
  };

  /**
   * "Apply all suggestions" may only apply suggestions that exist. Reported from live use: the Screener offered it
   * while no mail on screen showed what the suggestion would be — and the button was worse than dead. It read
   * `x.ai?.dest ?? "ohbox"`, and on a live account `x.ai` is ALWAYS null, so the fallback decided every row: one
   * press meant "accept every waiting stranger into the Ohbox and promote a rule for each", under a label claiming to
   * apply suggestions the user had never been shown — on a backlogged mailbox, hundreds of senders dispatched 240 ms
   * apart, with one Undo toast arriving minutes after the first move. A consent gate whose bulk control silently
   * grants consent is the product inverted.
   */

  /**
   * So the fallback is GONE — not replaced: `only` restricts the bulk to rows carrying a suggestion, `dest` is read
   * from that suggestion with no default, and with no suggestions the set is empty — the surface additionally
   * declines to render the control (`ScreenerView.tsx`), because an inert button is its own small lie.
   */
  const applyAll = (
    scopeOf: (x: ScreenerSenderDTO) => DecisionScope,
    confirmed?: ConfirmedSenders,
    picked?: boolean,
  ) =>
    bulk(
      (x) => acceptDestOf(x)!, // a row without one is excluded by the predicate below
      scopeOf,
      (snaps) => {
        const n = (d: DecisionDestination) => snaps.filter((x) => x.dest === d).length;
        const parts = [
          n("ohbox") ? t("bulkOhbox", { count: n("ohbox") }) : null,
          n("reads") ? t("bulkReads", { count: n("reads") }) : null,
          n("receipts") ? t("bulkReceipts", { count: n("receipts") }) : null,
          n("screened") ? t("bulkScreened", { count: n("screened") }) : null,
          n("spam") ? t("bulkSpam", { count: n("spam") }) : null,
        ].filter(Boolean);
        // The sentence is owed only if this batch actually DEMOTED somebody. A run of Ohbox,
        // Reads and Receipts arms nothing, and appending it there would be false — those three
        // are a KEEP, and Reads and Receipts were deliberately removed from the unsubscribe
        // service's actionable set.
        //
        // BOTH REJECTS ARE COUNTED, and `spam` is not defensive padding: this control used to
        // exclude spam from what it applies, and no longer does (see the predicate below). A
        // condition written on `screened` alone would silently say nothing about a batch of
        // twelve spam verdicts — the largest single hand-off to the mechanism this surface can
        // make — which is the disclosure failing precisely where it matters most.
        const unsub = snaps.some((x) => x.claim !== "none") ? "true" : "false";
        return t("toastBulkDecided", { count: snaps.length, parts: parts.join(" · "), unsub });
      },
      // A plain `hold` has nothing to accept ({@link acceptDestOf}): the classifier declined to
      // place this sender and left the choice to the person working the queue — acting on it in
      // bulk is a consent gate granting consent. The one hold that is applied is an answer of
      // Spam, which lets nobody in.

      // And it is the ONLY exclusion. Spam used to be the second, arguing that spam is a
      // judgement about a stranger and `markAllSpam` already exists. Reported from live use:
      // "when auto-applying the AI suggestions it stops at the spam" — a control labelled
      // "Apply 12" that leaves five rows standing has failed halfway as far as anyone using it
      // can tell. The safety argument does not survive what the press does: a spam decision is
      // `{decision:"no", dest:"spam"}` — a MOVE to `ohmail/Quarantine` plus the same rule and
      // retro pass every destination writes; nothing is deleted, the Spam segment lists the
      // pile with "Not spam" verbs on every row, and `undo` covers the window. It is exactly as
      // reversible as the screen-out this control always performed. `markAllSpam` stays: it
      // answers a different question ("all of this is junk") and needs no suggestions.
      (x) => acceptDestOf(x) !== null,
      confirmed,
      picked,
    );

  const markAllSpam = (
    scopeOf: (x: ScreenerSenderDTO) => DecisionScope,
    only?: (x: ScreenerSenderDTO) => boolean,
    confirmed?: ConfirmedSenders,
  ) =>
    bulk(
      () => "spam",
      scopeOf,
      // The highest-volume path to the mechanism there is — forty senders in one press, every one
      // of them a reject — so this summary is where the sentence matters most, not least.
      (snaps) =>
        t("toastBulkSpam", {
          count: snaps.length,
          unsub: snaps.some((x) => x.claim !== "none") ? "true" : "false",
        }),
      only,
      confirmed,
    );

  /**
   * Releasing a sender the Screener already decided about. There is no un-screen endpoint: `decide` resolves `:id`
   * only against mail whose DESIRED folder is still `ohmail/Screener`, so a screened-out or quarantined
   * representative is a 404; per-message `move` releases the mail physically filed here, beside the rule write
   * {@link releaseRules} names — the sender's own holding rule retargeted, or, when a DOMAIN rule holds them, an
   * address rule that outranks it for this sender alone (live, 2026-08-19: bare moves were re-presented by the rule).
   * @param segment the pile the sender is released FROM — named by a refusal, and where they remain if refused.
   */
  const release = (
    sender: ScreenerSenderDTO,
    dest: DecisionDestination,
    segment: "screened" | "spam",
    collect?: KeptReleaseCollector,
  ) => {
    // The RAW mirror, exactly as `commit` re-reads it: rules and physical folders are locations,
    // and the projected reader answers presentations.
    const raw = engine.read();
    const wanted = FOLDER_OF_VIEW[dest];
    const segFolder = segment === "spam" ? FOLDER_OF_VIEW.spam : FOLDER_OF_VIEW.screened;
    const rules = releaseRules(raw, sender.from.address, segFolder, wanted);
    if (rules.kind === "stands") {
      ruleStands(sender, segment, rules.domain, collect);
      return;
    }
    const create =
      rules.kind === "none"
        ? ruleForReleasedSender(raw.list<RuleDTO>("rule"), sender.from.address, wanted, sender.id)
        : null;
    const mutations = create ? [create] : rules.mutations;
    // ONE SENTENCE PER WRITE, because only one is true: no rule, their own rule retargeted, or an
    // address rule beside a domain rule that still decides everyone else there.
    const said = {
      count: sender.held.length,
      sender: displayAddress(sender.from.address),
      dest: piles[dest],
    };
    const sentence =
      rules.kind === "address"
        ? t("toastReleasedAddress", { ...said, domain: displayDomain(rules.domain) })
        : t(create || rules.kind === "retarget" ? "toastReleasedRuled" : "toastReleased", said);
    const moveIds = physicallyHeldIn(raw, sender, segFolder);
    /* The way back of every move, read at the press — before anything below dispatches. */
    const pressInverses = moveIds.map((messageId) =>
      inverseOfPress(raw, releaseMove(messageId, wanted, writesTheRule(mutations))),
    );
    // Keep the session's spam mark on refusal. Only retire the exact pin that was pressed.
    const after = (ok: boolean) => {
      if (ok && segment === "spam" && s.pins.includes(sender)) {
        s.pins = s.pins.filter((pin) => pin !== sender);
        bump();
      }
    };
    if (releaseWithUndo(sender, segment, dest, mutations, moveIds, sentence, after, collect)) return;
    // Both halves are WATCHED: the optimistic sentence at the press, the truth when the wire has answered.
    void releaseHeld(mutations, moveIds, wanted).then((tally) => {
      after(releaseSaid(tally, sender, segment, collect));
      if (collect !== undefined) {
        // No window raised this press, so nothing was held and no rule way back is owed.
        keptOf(
          collect,
          sender,
          null,
          mutations,
          moveIds,
          wanted,
          writesTheRule(mutations),
          pressInverses,
          [],
          tally,
          sentence,
        );
      }
    });
    if (collect === undefined) toast(sentence);
  };

  /**
   * A PRESS THAT WOULD HAVE TO CHANGE A DOMAIN RULE, said and not performed: a rule for the whole
   * domain decides this sender, and rewriting it from one sender's row would move everyone there.
   * Nothing is written or moved; the sentence names the rule and where it can be changed.
   */
  const ruleStands = (
    sender: ScreenerSenderDTO,
    segment: "screened" | "spam",
    domain: string,
    collect?: KeptReleaseCollector,
  ) => {
    if (collect !== undefined) {
      // Nothing was written or moved: the record says the standing rule refused the press.
      collect({
        sender,
        held: null,
        sent: [],
        inverses: [],
        ruleInverses: [],
        pin: null,
        status: "refused",
        sentence: null,
      });
      return;
    }
    toast(
      t("toastReleaseRuleStands", {
        sender: senderLabel(sender),
        place: segment === "spam" ? t("segSpam") : t("segScreened"),
        domain: displayDomain(domain),
      }),
      { duration: UNDO_MS },
    );
  };

  const allowScreened = (
    sender: ScreenerSenderDTO,
    dest: Exclude<DecisionDestination, "screened">,
    collect?: KeptReleaseCollector,
  ) => {
    clearRefused(sender);
    /* The dispatch census pins these two calls by their three-argument form; a press with a
       collector in hand makes the same call with the collector beside them. */
    if (sender.derived) {
      if (collect === undefined) release(sender, dest, "screened");
      else release(sender, dest, "screened", collect);
      return;
    }
    if (collect === undefined) decide(sender, dest, { read: false, scope: "sender" });
    else decide(sender, dest, { read: false, scope: "sender" }, collect);
  };

  const askAgain = (
    sender: ScreenerSenderDTO,
    segment: "screened" | "spam",
    collect?: KeptReleaseCollector,
  ) => {
    clearRefused(sender);
    if (sender.derived) {
      const raw = engine.read();
      const from = segment === "spam" ? FOLDER_OF_VIEW.spam : FOLDER_OF_VIEW.screened;
      const holding = holdingRules(raw, sender.from.address, from);
      const wide = holding.find((r) => r.kind !== "sender");
      if (wide) {
        ruleStands(sender, segment, ruleMatchKey(wide.match), collect);
        return;
      }
      const updates: EngineMutation[] =
        holding.length === 0
          ? [
              {
                kind: "rule_create",
                ruleKind: "sender",
                match: senderKey(sender.from.address),
                destination: FOLDER_OF_VIEW.screener,
                applyRetro: false,
              },
            ]
          : oneRowPerKey(holding).map((r) => ({
              kind: "rule_update",
              ruleId: r.id,
              destination: FOLDER_OF_VIEW.screener,
              applyRetro: false,
            }));
      const back = physicallyHeldIn(raw, sender, from);
      /* The way back of every move, read at the press — before anything below dispatches. */
      const pressInverses = back.map((messageId) =>
        inverseOfPress(raw, releaseMove(messageId, FOLDER_OF_VIEW.screener, writesTheRule(updates))),
      );
      if (
        releaseWithUndo(
          sender,
          segment,
          "screener",
          updates,
          back,
          t("toastAskAgain", { sender: senderLabel(sender) }),
          undefined,
          collect,
        )
      )
        return;
      void releaseHeld(updates, back, FOLDER_OF_VIEW.screener).then((tally) => {
        releaseSaid(tally, sender, segment, collect);
        if (collect !== undefined) {
          // No window raised this press, so nothing was held and no rule way back is owed.
          keptOf(
            collect,
            sender,
            null,
            updates,
            back,
            FOLDER_OF_VIEW.screener,
            writesTheRule(updates),
            pressInverses,
            [],
            tally,
            t("toastAskAgain", { sender: senderLabel(sender) }),
          );
        }
      });
      if (collect === undefined) toast(t("toastAskAgain", { sender: senderLabel(sender) }));
      return;
    }
    s.overrides.add(sender.id);
    bump();
    if (collect !== undefined) {
      // The override IS the record: its key is what this press's own Undo takes back.
      collect({
        sender,
        held: { kind: "override", id: sender.id },
        sent: [],
        inverses: [],
        ruleInverses: [],
        pin: null,
        status: "done",
        sentence: t("toastAskAgain", { sender: senderLabel(sender) }),
      });
      return;
    }
    toast(t("toastAskAgain", { sender: senderLabel(sender) }));
  };

  const notSpamToWaiting = (row: SpamRow, collect?: KeptReleaseCollector) => {
    if (row.pinned) return;
    askAgain(row.sender, "spam", collect);
  };

  /** The sentence a pinned row's fallback release says — the pin branch's optimistic tail. */
  const pinnedFallbackSentence = (sender: ScreenerSenderDTO, widened: string | null): string =>
    widened === null
      ? t("toastNotSpamOhbox", { sender: senderLabel(sender) })
      : t("toastNotSpamOhboxAddress", { sender: senderLabel(sender), domain: displayDomain(widened) });

  const notSpamToOhbox = (row: SpamRow, collect?: KeptReleaseCollector) => {
    clearRefused(row.sender);
    let widened: string | null = null;
    if (row.pinned) {
      // The decide that pinned this sender PROMOTED a rule to `ohmail/Quarantine` server-side,
      // and by now the drain has put it in the mirror. Releasing the mail while that rule stands
      // is the leckker defect one press later: the moved mail re-presents in Spam and every
      // future arrival is quarantined. Their own rule is retargeted to INBOX beside the moves; a
      // DOMAIN rule (a domain-scoped spam decision) stays, and an address rule outranks it.
      const rules = releaseRules(reader, row.sender.from.address, FOLDER_OF_VIEW.spam, "INBOX");
      if (rules.kind === "stands") {
        ruleStands(row.sender, "spam", rules.domain, collect);
        return;
      }
      if (rules.kind === "address") widened = rules.domain;
      // The engine already filed this sender's held mail to Quarantine —
      // release it to the Ohbox with real move mutations.
      const quarantined = reader
        .list<EngineMessage>("message")
        .filter((m) => m.folder === FOLDER_OF_VIEW.spam && m.from.address === row.sender.from.address);
      /* The way back of every move, read at the press — before anything below dispatches. */
      const pressInverses = quarantined.map((m) =>
        inverseOfPress(reader, releaseMove(m.id, "INBOX", writesTheRule(rules.mutations))),
      );
      /**
       * The pin is optimistic state, and it is the one piece the engine cannot roll back. Every other reversal on
       * this segment is undone for us — the engine drops its overlay and the derived row reappears. The pin is this
       * session's memory of a spam decision, which `pinnedKeys` uses to hold the derived row for the same address OUT
       * of the list. "The derived row comes back anyway" is not an argument for dropping it: for a sender with one
       * quarantined message it returns under the same id, but a sender with OTHER, NEWER quarantined mail gets a row
       * minted on the newest message (`selectors.ts#screenerSegments`) — an id this press never named, `refusalKeys`
       * does not cover, and the refusal renders as nothing. Restoring the pin keeps the row that was pressed, with
       * the id the mark is on and its still-true "You marked this" caption.
       */

      /**
       * Restored at its own index (a pin's position is the order the reader marked senders in), guarded on absence so
       * a re-pinned sender is not listed twice.
       */
      const pinAt = s.pins.findIndex((p) => p.id === row.sender.id);
      s.pins = s.pins.filter((p) => p.id !== row.sender.id);
      bump();
      /* THE PIN STAMPS EVERY RECORD THIS PRESS RAISES: the pin it dropped and its place — the
         thing this press's own Undo restores when the release is refused or waits. */
      const kept = collect === undefined ? undefined : stampPin(collect, row.sender, pinAt);
      const repin = (ok: boolean) => {
        if (ok) return;
        /* The pin goes back for a wait as well as for a refusal: nothing has moved in either
           case, and the derived row this session hid would otherwise come back unmarked. */
        if (!s.pins.some((p) => p.id === row.sender.id)) {
          const back = [...s.pins];
          back.splice(pinAt < 0 ? s.pins.length : pinAt, 0, row.sender);
          s.pins = back;
        }
        bump();
      };
      const sentence =
        widened === null
          ? t("toastNotSpamOhbox", { sender: senderLabel(row.sender) })
          : t("toastNotSpamOhboxAddress", {
              sender: senderLabel(row.sender),
              domain: displayDomain(widened),
            });
      if (
        releaseWithUndo(
          row.sender,
          "spam",
          "ohbox",
          rules.mutations,
          quarantined.map((m) => m.id),
          sentence,
          repin,
          kept,
        )
      )
        return;
      void releaseHeld(
        rules.mutations,
        quarantined.map((m) => m.id),
        "INBOX",
      ).then((tally) => {
        /* The dispatch census pins this call by its three-argument form; the collector rides
           beside it when a press is collecting. */
        if (collect === undefined) {
          repin(releaseSaid(tally, row.sender, "spam"));
          return;
        }
        repin(releaseSaid(tally, row.sender, "spam", collect));
        if (kept !== undefined) {
          // No window raised this press, so nothing was held and no rule way back is owed.
          keptNoWindow(
            kept,
            row.sender,
            rules.mutations,
            quarantined.map((m) => m.id),
            "INBOX",
            pressInverses,
            tally,
            sentence,
          );
        }
      });
    } else if (row.sender.derived) {
      release(row.sender, "ohbox", "spam", collect);
      return;
    } else if (collect === undefined) {
      decide(row.sender, "ohbox", { read: false, scope: "sender" });
      return;
    } else {
      decide(row.sender, "ohbox", { read: false, scope: "sender" }, collect);
      return;
    }
    if (collect === undefined) toast(pinnedFallbackSentence(row.sender, widened));
  };

  const notSpamToPlace = (
    row: SpamRow,
    dest: Exclude<DecisionDestination, "spam">,
    collect?: KeptReleaseCollector,
  ) => {
    /* The dispatch census pins these three calls by their argument forms without a collector;
       a press collecting makes the same calls with the collector beside them. */
    if (dest === "ohbox") {
      if (collect === undefined) notSpamToOhbox(row);
      else notSpamToOhbox(row, collect);
      return;
    }
    clearRefused(row.sender);
    if (row.sender.derived) {
      if (collect === undefined) release(row.sender, dest, "spam");
      else release(row.sender, dest, "spam", collect);
      return;
    }
    if (row.pinned) {
      s.pins = s.pins.filter((p) => p.id !== row.sender.id);
      bump();
    }
    if (collect === undefined) decide(row.sender, dest, { read: false, scope: "sender" });
    else decide(row.sender, dest, { read: false, scope: "sender" }, collect);
  };

  /**
   * The ticked rows frozen at the press, deduplicated by the sender identity the rest of this
   * file uses — the first occurrence of a sender wins; the same sender ticked twice is pressed once.
   */
  const frozenKept = (rows: readonly (ScreenerSenderDTO | SpamRow)[]): SpamRow[] => {
    const pressed: SpamRow[] = [];
    const seen = new Set<string>();
    for (const given of rows) {
      const row: SpamRow = "sender" in given ? given : { sender: given, pinned: false };
      const key = senderKey(row.sender.from.address);
      if (seen.has(key)) continue;
      seen.add(key);
      pressed.push(row);
    }
    return pressed;
  };

  /**
   * The group's ONE Undo lives in `group-undo.ts`: it owns each press's ending (held, sent, replaced,
   * or lost) and reverses what really landed, by the server's own proof. `groupDeps` feeds it the
   * window, the decision and override doors, the pre-press rules and the pin, and `ctrl` is the one
   * controller this press raises — built before its first write, so a `z` inside the wait is kept.
   */

  /**
   * THE ONE PRESS A GROUP RAISES PER TICKED SENDER: the panel's own verb for this segment and
   * destination — ask-again for either pile, the release verb out of Screened, the spam rescue out
   * of Spam — with the group's collector beside it. The same call the panel makes for one row.
   */
  const pressOneKept = (
    segment: "screened" | "spam",
    row: SpamRow,
    dest: Exclude<DecisionDestination, "screened" | "spam"> | "askAgain",
    collect: KeptReleaseCollector | undefined,
  ): void => {
    if (dest === "askAgain") askAgain(row.sender, segment, collect);
    else if (segment === "screened") allowScreened(row.sender, dest, collect);
    else notSpamToPlace(row, dest, collect);
  };

  /**
   * ONE PRESS OVER THE TICKED SENDERS of a kept pile. The rows are frozen at the press and
   * deduplicated by the sender identity the rest of this file uses; one press per sender starts
   * with the group's collector, each part settles independently, and the whole group owes ONE
   * report — the one-sender sentences of the parts that stood, the catalogue's counts for the
   * parts the wire refused or another computer owes — and ONE Undo: every hold cancelled by its
   * own kind (a replacement hold of another press is never touched), the remaining inverses built
   * per sender at the Undo, and a pin restored only where its sender really came back. With one
   * sender after the dedupe this is today's path unchanged.
   */
  /** A group's report where nothing can be taken back says so, unless nothing was done. */
  const withoutUndo = (sentence: string, records: readonly KeptReleaseRecord[]): string =>
    records.some((record) => record.status === "done") ? `${sentence} ${tSession("noUndoHere")}` : sentence;

  /**
   * The group controller's doors into this state: the routing window (cancel and restart by press
   * id), the decision door (cancel and rearm an armed decision, by the identity of its pending
   * entry so a replacement is never touched), the ask-again override key, the rules as they were
   * before the press, and the pin. Built per press over the state as it stands at the press.
   */
  const groupUndoFor = (win: ScreenerReleaseWindow | undefined): GroupUndoDeps => ({
    window: {
      cancel: (address, id) => win?.cancel(address, id) ?? false,
      restart: (address, pressId) => win?.restart(address, pressId) ?? false,
    },
    cancelDecision: (id, token) => s.pending.get(id) === token && cancelPending(id),
    rearmDecision: (id, token) => {
      const entry = s.pending.get(id);
      if (entry !== token) return false;
      clearTimeout(entry.commitTimer);
      entry.commitTimer = setTimeout(() => commit(id), COMMIT_MS);
      return true;
    },
    pendingOf: (id) => s.pending.get(id),
    deleteOverride: (id) => s.overrides.delete(id),
    prePressRules: engine.verbRead().list<RuleDTO>("rule"),
    ruleNow: (ruleId) => engine.verbRead().get<RuleDTO>("rule", ruleId) ?? undefined,
    ruleDeleted: (ruleId) => engine.store.isTombstoned?.("rule", ruleId) === true,
    pinned: (senderId) => s.pins.some((existing) => existing.id === senderId),
    pin: (sender, at) => {
      const index = at < 0 ? s.pins.length : at;
      s.pins = [...s.pins.slice(0, index), sender, ...s.pins.slice(index)];
      bump();
    },
    bump,
  });

  const correctKept = (
    segment: "screened" | "spam",
    rows: readonly (ScreenerSenderDTO | SpamRow)[],
    dest: Exclude<DecisionDestination, "screened" | "spam"> | "askAgain",
  ): void => {
    const pressed = frozenKept(rows);
    if (pressed.length === 0) return;
    if (pressed.length === 1) {
      pressOneKept(segment, pressed[0]!, dest, undefined);
      return;
    }
    /* THE RESERVATION IS TAKEN BEFORE THE FIRST WRITE STARTS: the group's one report is said only
       after every sender's answer has landed, and a `z` inside that wait is kept for it. */
    const win = releaseWindow;
    const reservation = win?.reserve?.() ?? null;
    // Built before the first write: its idempotent cancelAll answers a `z` inside the wait.
    const ctrl = createGroupUndo(groupUndoFor(win));
    if (reservation !== null) reservation.claim.atOnce = () => ctrl.cancelAll();
    const records: KeptReleaseRecord[] = [];
    let reported = false;
    /**
     * WHAT THE SENDERS THAT STOOD WENT TO, in one sentence. A press back to Waiting is not a move
     * to a place, so it says Waiting. The rule tail is said once for the whole group and only where
     * EVERY sender that stood got one — "New mail goes there too" over a group where one sender kept its
     * old rule would be false for the rest.
     */
    const movedSentence = (stood: readonly KeptReleaseRecord[]): string =>
      dest === "askAgain"
        ? t("toastSendersBackWaiting", { count: stood.length })
        : t("toastSendersMoved", {
            count: stood.length,
            place: piles[dest],
            ruled: stood.every((record) => writesTheRule(record.sent.map(({ mutation }) => mutation)))
              ? "true"
              : "false",
          });
    const report = (): void => {
      if (reservation !== null && reservation.signal.aborted) {
        // The mount went away: no one is left to hear the answer, so it is discarded whole.
        reservation.drop();
        return;
      }
      /* The parts that STOOD: a redundant press is done but did nothing, and carries no sentence —
         it is not one of the senders that moved, and counting it would claim a move that never was. */
      const stood = records.filter((record) => record.status === "done" && record.sentence !== null);
      const refused = records.filter((record) => record.status === "refused");
      const waiting = records.filter((record) => record.status === "waiting");
      /* ONE SENTENCE PER ENDING, counted over SENDERS — not one sentence per sender, which over five
         is five reports in a row. What stood names the place it went to and, once for the whole
         group, that their new mail follows; what did not go and what waits are counted beside it,
         each only when there is one. */
      const left = [
        ...(refused.length > 0 ? [t("toastSendersNotMoved", { count: refused.length })] : []),
        ...(waiting.length > 0 ? [t("toastSendersWait", { count: waiting.length })] : []),
      ];
      const parts = [...(stood.length > 0 ? [movedSentence(stood)] : []), ...left];
      if (reservation !== null && !reservation.ownsOffer()) {
        /* No one hears a gone mount; behind a newer press, what did not go through is still said — it has no other voice. */
        reservation.drop();
        if (left.length > 0) toast(left.join(" "));
        return;
      }
      const sentence = parts.join(" ");
      if (sentence === "") {
        // Every press was redundant — nothing was done, and nothing is owed a report.
        reservation?.drop();
        return;
      }
      /* HOW MANY THIS UNDO TAKES BACK: the senders that held something or owe a way back. A refusal
         and a wait hold nothing and send nothing, so neither is among them — the sentence counts
         what comes back, never what the press merely touched. */
      const back = records.filter(
        (record) => record.held !== null || record.inverses.length > 0 || record.ruleInverses.length > 0,
      ).length;
      if (reservation === null || win === undefined || back === 0) {
        // Nothing to take back — the claim goes with the offer that never was.
        reservation?.drop();
        toast(withoutUndo(sentence, records));
        return;
      }
      // The report's moment restarts every held press's clock; the Undo reads each ending at Undo time.
      ctrl.rearm();
      const { signal } = reservation;
      win.toastWithUndo(
        sentence,
        () => ctrl.buildInverses(records),
        { cancel: () => ctrl.cancelAll(), undone: t("toastSendersRestored", { count: back }) },
        reservation.claim,
        { engine, signal, ready: ctrl.settled, shouldReportSuccess: () => !ctrl.hasSkipped() },
      );
    };
    const press: KeptReleaseCollector = (record) => {
      records.push(record);
      if (!reported && records.length >= pressed.length) {
        reported = true;
        report();
      }
    };
    for (const row of pressed) {
      let answered = false;
      // The controller adopts each record as it arrives; the group's register hook rides along.
      const once: KeptReleaseCollector = Object.assign(
        (record: KeptReleaseRecord): void => {
          if (answered) return;
          answered = true;
          ctrl.adopt(record);
          press(record);
        },
        { register: (ref: { id: string; address: string }) => ctrl.register(ref) },
      );
      try {
        pressOneKept(segment, row, dest, once);
      } catch {
        // A press that threw before any path could answer still owes the group its answer: the wire
        // never saw it, so the honest record is a refusal with nothing held and nothing sent.
        if (!answered) once(keptRefused(row.sender));
      }
    }
  };

  const deleteSpam = (row: SpamRow) => {
    if (row.pinned) s.pins = s.pins.filter((p) => p.id !== row.sender.id);
    // The ADDRESS, not the row id: a spam sender's derived row is minted on their newest
    // quarantined message, so a hide keyed on the pressed id came back the moment newer spam
    // arrived from the same sender — deleted, and back on the next drain.
    else s.hidden.add(senderKey(row.sender.from.address));
    bump();
    toast(t("toastDeleted", { sender: senderLabel(row.sender) }));
  };

  /* A LETTER ITS PROVIDER FAILED, decided alone: one `move` out of the gate, never a rule, a decision
     or a contact. "Not from …" files it in Spam; "It's from …" places it in the Ohbox as the person's
     own placement. The move's inverse is its Undo. */
  const fileFailed = async (id: string, to: "spam" | "ohbox"): Promise<void> => {
    const letter = segments.failedAtGate.find((f) => f.id === id);
    if (letter === undefined) return;
    const move: EngineMutation = {
      kind: "move",
      messageId: id,
      folder: FOLDER_OF_VIEW[to],
      from: FOLDER_OF_VIEW.screener,
    };
    const inverses = inverseMutations(engine.verbRead(), move);
    const sender = displayAddressee(letter.from.name, letter.from.address);
    const verdict = await engine.mutate(move).then(pressVerdict, () => PRESS_THREW);
    if (verdict.kind === "silent") return;
    if (verdict.kind === "refused") {
      toast(t("toastReleaseFailed", { sender, place: t("title") }), { duration: UNDO_MS });
      return;
    }
    if (verdict.kind === "queued") {
      toast(releaseWaitSentence([verdict], sender), { duration: UNDO_MS });
      return;
    }
    const sentence = ts("toastMoved", { place: piles[to], count: 1, sender });
    if (releaseWindow) releaseWindow.toastWithUndo(sentence, inverses);
    else toast(sentence);
  };

  const flush: ScreenerState["flush"] = (options) => {
    for (const [id, entry] of s.pending) {
      // A batch becomes flushable once every row has been staged under its shared offer.
      if (!entry.quiet || (!options?.individualOnly && entry.offer)) commit(id);
    }
  };

  // The phone writes its journal through the native bridge. A refusal can
  // arrive after the press has already opened Undo. End that window now. Ticked senders go back instead.
  useLayoutEffect(() =>
    onDurabilityLost(() => {
      for (const unsaved of [...s.pickedRuns]) unsaved();
      flush();
    }),
  );

  /* Ends the Undo windows still open, as this render knows them. */
  const unheld = useRef(() => {});
  unheld.current = () => {
    // What a bulk has not staged yet stands on disk, for whoever has the lock.
    for (const stop of [...s.runs]) stop();
    for (const id of [...s.pending.keys()]) commit(id);
  };

  /**
   * THE PRESSES ON DISK, FROM THE FIRST PAINT. What a tab that is gone left behind comes here and becomes this tab's
   * own ({@link openPressJournal}); its senders are hidden at once and its decisions wait for the effect below. An
   * expired one is a press that will never be carried out, and that is said out loud: the sender stands in the queue
   * again, undecided, with nothing else to explain it.
   *
   * A Screener that goes, with its session or its mailbox, ends every Undo it offers and lets go: what it had pressed
   * stands on disk, and the next Screener of that account carries it out, at once where it is already there.
   */
  useLayoutEffect(() => {
    const scope = owner.current;
    journal.current = openPressJournal({
      scope,
      locks: pressLocks() ?? channelLocks(`ohmail.screener.locks.${scopeSuffix(scope)}`),
      now: () => Date.now(),
      onChange: bump,
      onInherited: (rows) => {
        inherited.current = [...inherited.current, ...rows];
        bump();
      },
      onUnheld: () => unheld.current(),
      onExpired: (rows) => {
        const { name, address } = rows[0]!.from;
        toast(t("toastIntentExpired", { count: rows.length, name: displayAddressee(name, address) }), {
          duration: UNDO_MS,
        });
      },
    });
    return () => {
      for (const stop of [...s.runs]) stop();
      for (const entry of s.pending.values()) {
        clearTimeout(entry.commitTimer);
        clearTimeout(entry.outTimer);
        entry.offer?.abort();
      }
      s.pending.clear();
      s.staged.clear();
      s.out.clear();
      inherited.current = [];
      journal.current?.close();
      journal.current = null;
    };
  }, []);

  /**
   * AN INHERITED DECISION GOES OUT AS SOON AS THE MIRROR CAN CARRY IT, which at boot is not at once. A derived row's id
   * is a representative MESSAGE id: before the first drain nothing answers to it, and a dispatch then would refuse the
   * decision locally, "Not saved" on a row nobody is looking at. So this re-runs on `version`, the mirror's own
   * revision, and sends only what the mirror can name; a fixture intent goes on the first pass. No timer and no
   * deadline on purpose: one would have to choose between a cold mirror and a lost decision, and what is not sent
   * stands on disk for the next tab, up to {@link INTENT_TTL_MS}.
   *
   * AND NOT ON A MAILBOX THIS INSTALL NO LONGER ORGANIZES: the record outlives the session that wrote it. `blocked`
   * ONLY, on the same argument the live guard makes: a decision an organizer WILL carry out is one the person made and
   * the product kept. Only the state with nowhere to send it withholds.
   */
  useEffect(() => {
    if (role.mode === "blocked" || inherited.current.length === 0) return;
    const raw = engine.read();
    // A sender past the first page is in no mirror, and at the gate by the store's own word.
    const named = (id: string) =>
      raw.get<EngineMessage>("message", id) != null ||
      screenerWaitingNames(raw, id) ||
      onwardIds.current.has(id);
    const ready = inherited.current.filter(
      ({ intent: r }) =>
        !r.derived ||
        (r.confirmedIds === undefined
          ? named(r.id)
          : confirmedSyncEngine(engine) !== null &&
            // Older phone journals can contain a decision that matched no letters.
            // There is nothing to hydrate for it. Report the refusal and release the sender.
            ((!r.confirmedIds.length && !r.inboxIds?.length) ||
              [...r.confirmedIds, ...(r.inboxIds ?? [])].some(named))),
    );
    if (ready.length === 0) return;
    inherited.current = inherited.current.filter((r) => !ready.includes(r));
    for (const r of ready) dispatchDecision({ ...r.intent, unsubscribeIds: [] }, r);
  }, [version, tick, role.mode, onwardLive.rows]);

  /**
   * See {@link HeldBodyStall}. The RAW reader, deliberately: the projection answers where a
   * message PRESENTS, and this asks one question about the message itself — is it in the mirror
   * at all. A row the mirror does not hold is one `hydrateBody` will never fetch.
   */
  const bodyStall = (messageId: string): HeldBodyStall | null =>
    reader.get<EngineMessage>("message", messageId) ? null : "absent";

  // A pinned sender and the DERIVED row for the same address are the same sender: the
  // pin is this session's memory of a decision whose mail the mirror now reports sitting
  // in `ohmail/Quarantine`. Without the address filter, marking a sender spam lists them
  // twice the moment the move lands.
  const screenedOut =
    s.overrides.size || s.pending.size
      ? segments.screenedOut.filter((row) => !s.overrides.has(row.id) && !s.pending.has(row.id))
      : segments.screenedOut;
  const pinnedKeys = new Set(s.pins.map((p) => senderKey(p.from.address)));
  const spam: SpamRow[] = [
    ...s.pins.map((p) => ({ sender: p, pinned: true })),
    ...segments.spam
      .filter(
        (x) =>
          !s.overrides.has(x.id) &&
          !s.pending.has(x.id) &&
          !s.hidden.has(senderKey(x.from.address)) &&
          !pinnedKeys.has(senderKey(x.from.address)),
      )
      .map((x) => ({ sender: x, pinned: false })),
  ];
  const pendingCounts: Record<DecisionDestination, number> = {
    ohbox: 0,
    reads: 0,
    receipts: 0,
    screened: 0,
    spam: 0,
  };
  const keptKeys =
    s.pending.size === 0
      ? null
      : {
          screened: new Set(screenedOut.map(({ from }) => senderKey(from.address))),
          spam: new Set(spam.map(({ sender }) => senderKey(sender.from.address))),
        };
  for (const { dest, read, sender } of s.pending.values()) {
    if (role.mode !== "organizer") break;
    if (dest === "screened" || dest === "spam") {
      if (!keptKeys?.[dest].has(senderKey(sender.from.address))) pendingCounts[dest]++;
    } else if (!sender.derived && !read) {
      // Fixture letters have no mirror row until the decision lands.
      pendingCounts[dest] += sender.held.length;
    }
  }
  /* Every row `refused` may be asked about. Empty unless something was given up on, which is rare. */
  const givenUp = givenUpRowIds(
    abandonedNow,
    abandonedNow.length === 0 ? [] : [...waiting, ...segments.screenedOut, ...spam.map((r) => r.sender)],
  );

  /**
   * WHAT A DECIDING VERB DOES ON A MAILBOX THIS INSTALL DOES NOT ORGANIZE — say so, do nothing. ONE sentence for all
   * seven verbs, and one wall for all seven, which is the point of putting it at the return rather than at the top of
   * each: the list below is complete by construction, and a verb added later that is not wrapped is a verb visibly
   * outside the guard rather than one that silently escaped it. `test/screener-reader.test.ts` asserts the exact set.
   * It raises a toast and does NOT touch `s.refused`: that mark means "the wire would not take your decision", which
   * is a thing that happened to a row. Nothing happened to a row here — nothing was armed, nothing was dispatched, no
   * overlay moved, and the queue does not flicker.
   */
  const refuseReadOnly = (): void => {
    // Nothing organizes the mailbox: "another organizer has it" would be false, so say what is true.
    const r = role.pressRefusal ?? (readerHolder(role)?.nobody ? { kind: "nobody" as const } : null);
    if (r && (r.kind === "nobody" || r.kind === "starting")) {
      toast(`${t("notFiled")} ${organizerRefusalSentence(r, tWhy)}`);
      return;
    }
    /* NOBODY HOLDS IT: no other organizer to name, so the sentence names none (the seen-once
       self-host note). */
    toast(
      role.name
        ? t("readerRefused", { name: role.name })
        : role.reason === "no_organizer"
          ? t("readerRefusedNobody")
          : t("readerRefusedUnknown"),
    );
  };
  /**
   * WHAT A READER MAY NOT DO WHATEVER ITS ORGANIZER OFFERS — a MOVE, and the sentence says so. Releasing a
   * screened-out sender, rescuing mail out of Quarantine and deleting it are folder moves against mail another
   * install is organizing. They are refused for EVERY reader, in both modes, because the channel a decision travels
   * carries a decision and nothing else: there is no vocabulary for "move this mail" in it, and inventing one here
   * would put two installs on the same folder at once, which is the invariant the whole organizer lease exists to
   * hold. Its own sentence, and not the decide refusal's: on a `pending` reader "this computer does not decide about
   * senders" is FALSE — it does, and the press works. What it does not do is move mail, which is a different thing to
   * be told.
   */
  const refuseMove = (): void => {
    /* THE ACCOUNT-SCOPED FORM, and it stays here rather than moving to the shared predicate.
       `mail-state.ts#readerMoveRefusal` asks about NAMED MAILBOXES, which is the right question
       for a message verb and the wrong one for the Screener: its queue does not say which mailbox
       a sender belongs to, so there is no id to pass, and a decision writes an ACCOUNT-scoped
       rule. The two share the sentence — the same catalogue keys — and differ in what they
       ask, which is the honest split. A holder that stopped is nobody, by the decider. */
    const who = readerHolder(role);
    toast(
      who?.nobody
        ? t("readerMoveRefusedNobody")
        : role.name
          ? t("readerMoveRefused", { name: role.name })
          : t("readerMoveRefusedUnknown"),
    );
  };
  const guardMove = <A extends unknown[]>(verb: (...args: A) => void) =>
    role.mode === "organizer" ? verb : (..._args: A) => refuseMove();
  /**
   * A DECIDING VERB — walled in `blocked` ONLY, and that is the whole of what the mode split
   * changed here.
   *
   * `pending` goes THROUGH: the press has an organizer to travel to, so refusing it would be the
   * mirror image of the defect this guard exists for — a control withheld from somebody whose
   * decision would in fact be carried out. What `pending` changes is the sentence AFTERWARDS,
   * which is `markQueued`'s business and not this one's.
   */
  /* A TAKEOVER THIS INSTALL ASKED FOR goes through: the door keeps the decision as a rule until the
     claim lands, and answers 202 or 409 where it cannot. */
  const guard = <A extends unknown[]>(verb: (...args: A) => void) =>
    role.takeoverAsked !== true && (role.mode === "blocked" || isNothingOrganizes(role.pressRefusal))
      ? (..._args: A) => refuseReadOnly()
      : verb;

  /* ── OHBOX MAIL FROM SENDERS NOBODY EVER DECIDED ABOUT ────────────────────────────────────
   *
   * Asked of the door ONCE per mount: the set changes
   * only when a rule, a contact or a placement does, and re-asking on every mirror bump would put
   * a request behind every body that lands during a drain. */
  const [screening, setScreening] = useState(false);
  useEffect(() => {
    void engine.refreshUnscreened().catch(() => {
      /* Silent, and deliberately: this is an OFFER, and a door that will not answer means there is
         none to make — which the absent row already says. */
    });
  }, [engine]);

  const unscreenedRows = useMemo(() => unscreenedGroups(engine.read()), [engine, version]);
  const unscreenedTotal = useMemo(() => unscreenedTotalOf(engine.read()), [engine, version]);
  const unscreenedAtLeast = useMemo(() => unscreenedTotalIsFloor(engine.read()), [engine, version]);
  const unscreenedReading = unscreenedStillReading(engine.read());

  /* NOT `useCallback`, for the press handler above's measured reason — see it for the render-scope
     census and the idle-hour renderer that made it a rule. */
  const pressUnscreened = (addresses?: readonly string[]): void => {
    if (screening) return;
    setScreening(true);
    if (syncIdentityOf(engine) === "unconfirmed") toast(t("unscreenedWaiting"));
    void engine
      .screenUnscreenedSenders(addresses)
      .then((count) => {
        // The count the SERVER moved, never the one on screen when the press happened: another
        // door may have decided a sender in between, and the sentence names what actually moved.
        reportScreened(toast, t, count, screenedBy);
      })
      .catch(() => {
        toast(t("unscreenedFailed"));
      })
      .finally(() => {
        setScreening(false);
      });
  };

  /* NO ROW WITHOUT MAIL TO SCREEN — and a reader never sees one either, because the server answers
     no groups for a mailbox this install does not organize. The `blocked` check is the belt: a
     mode that renders an inert press is its own small lie (the bulk strip's argument). */
  /* ONE TRUE NUMBER, OR NONE, WHILE WORK RUNS. Decisions taken here and not yet carried out move
     the server's count with every answer (it read 12, 24, 10 while a bulk applied), and a read
     still coming in parts is a floor that grows; the row waits until both are done. */
  const decisionsRunning = s.applying !== null || s.pending.size > 0 || pendingDecisions.length > 0;
  const unscreened: UnscreenedOffer | null =
    unscreenedTotal > 0 &&
    unscreenedRows.length > 0 &&
    role.mode !== "blocked" &&
    !decisionsRunning &&
    !unscreenedReading
      ? {
          total: unscreenedTotal,
          atLeast: unscreenedAtLeast,
          groups: unscreenedRows,
          screening,
          screen: pressUnscreened,
        }
      : null;

  /* WHAT OHMAIL FILED TO SPAM FOR CLAIMING A COMPANY — asked at mount and again when Spam's letters change. */
  const spamMark = useMemo(() => spamLettersMark(segments.spam), [segments]);
  const { notice: impersonationFiled, autoFiledSpam } = useImpersonationFiled(
    engine,
    role.mode === "blocked",
    spamMark,
    owner.current,
  );

  return {
    accountScope: scope,
    bulkUnsubscribeIds,
    impersonationFiled,
    wasAutoFiledSpam: (id) =>
      autoFiledSpam.has(id) && engine.read().get<EngineMessage>("message", id)?.placeDecided !== true,
    unscreened,
    failedAtGate: segments.failedAtGate,
    fileFailed: guardMove((id: string, to: "spam" | "ohbox") => {
      void fileFailed(id, to);
    }),
    waiting: visibleWaiting,
    reachOf,
    domainWaitingCount: (sender) => {
      if (
        !queueSettled ||
        firstPage?.page.copyBehind === true ||
        nextWaitingCursor !== null ||
        (segments.source !== "store" && engine.screenerWaitingAvailable()) ||
        waitingCount !== undecided.length
      )
        return null;
      const domain = domainOfAddress(senderKey(sender.from.address));
      return undecided.filter((row) => domainOfAddress(senderKey(row.from.address)) === domain).length;
    },
    senderConfirmed: (sender) => {
      if (!sender.derived || sender.held.length === 0) return false;
      const reader = engine.read();
      return sender.held.every(({ id }) => unsubscribeLetterOf(reader, id).authVerdict === "pass");
    },
    unsubClaimOf,
    waitingCount,
    decidedThisSession: new Set([
      ...Array.from(s.decidedHere.values(), (record) => record.sender),
      ...Array.from(s.pending.values(), (entry) => senderKey(entry.sender.from.address)),
    ]).size,
    waitingSource:
      segments.source === "store" ? "store" : engine.screenerWaitingAvailable() ? "device" : "local",
    queueAnswered: firstPage !== null,
    copyBehind: firstPage?.page.copyBehind === true,
    waitingMore: {
      available: segments.source === "store" && nextWaitingCursor !== null,
      loading: onwardLive.loading,
      failed: onwardLive.failed,
      load: loadMoreWaiting,
    },
    rereadWaiting,
    queueSettled,
    storeSettled,
    suggestedCount,
    spamAllCount: undecided.length,
    suggestedDests,
    unsuggestedSenders,
    suggestedSenders,
    applying: s.applying,
    screenedOut,
    pendingCounts,
    spam,
    isExiting: (id) => s.pending.has(id),
    leavingOf: (id) => {
      const dest = s.pending.get(id)?.dest;
      if (dest === undefined) return undefined;
      return DECISION_QUIET.has(dest) ? "fade" : "rail";
    },
    // The wire refused this row's decision, or the outbox gave it up: either way it did not land. A
    // row decided again says nothing about the old decision while the new one is in its window.
    refused: (id) => s.refused.has(id) || (givenUp.has(id) && !s.pending.has(id)),
    bodyStall,
    /**
     * THE SEVEN VERBS THAT WRITE, every one behind a wall — but not the SAME wall, and the split is the point rather
     * than an inconsistency. The first three express a DECISION about a sender, which is the one thing a reader's
     * organizer will carry out on its behalf, so they are open wherever there is an organizer to carry it out. The
     * last four MOVE MAIL — a release out of Screened, a rescue out of Quarantine, a delete — and no organizer takes
     * those from a reader in any mode. `flush` is deliberately outside both. It commits decisions ALREADY armed, so
     * on a blocked reader there are none and wrapping it would only make a route change raise a sentence about
     * nothing; on a pending one the armed decisions are exactly the ones that should be sent.
     */
    decide: guard(decide),
    applyAll: guard(applyAll),
    markAllSpam: guard(markAllSpam),
    allowScreened: guardMove(allowScreened),
    askAgain: guardMove(askAgain),
    notSpamToWaiting: guardMove(notSpamToWaiting),
    notSpamToOhbox: guardMove(notSpamToOhbox),
    notSpamToPlace: guardMove(notSpamToPlace),
    correctKept: guardMove(correctKept),
    deleteSpam: guardMove(deleteSpam),
    flush,
    role,
    pending: pendingDecisions,
    decided,
    notApplied,
  };
}

export function reportScreened(
  report: ToastFn,
  t: Translator,
  count: number,
  organizer: string | null,
): void {
  if (count <= 0) {
    report(t("unscreenedMovedNone"));
    return;
  }
  report(t("unscreenedMoved", { count }), {
    line: t("unscreenedMovedLine", { who: organizer ?? t("unscreenedOrganizer") }),
  });
}
