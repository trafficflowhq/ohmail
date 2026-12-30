"use client";

/**
 * Buying AI suggestions for the Screener — the control that names the cost BEFORE it spends. Separate from
 * `screener-state.ts` because the mirror never carries a suggestion (`/sync` is a feed of changes to mail;
 * advice about mail is not one), so a live account rendered "No suggestion" on every row until something
 * asked. This holds the suggestions known so far (joined onto rows by sender address) and one purchase's
 * state machine. The spend rule: credits never move without an action that named the cost first — the dry
 * run prices the exact set on the SERVER (a price computed here would be a second eligibility rule that
 * drifts), and the batch is an explicit list taken from the FRONT of the queue in its own order, so the
 * same press twice covers the same senders.
 */

import { useEffect, useRef, useState } from "react";
import type { ScreenerHoldDetail, ScreenerHoldReason, ScreenerQuoteGrant } from "@ohmail/wire";
import { useStableCallback } from "../press/stable-callback.js";
import { senderKey } from "@ohmail/client-engine";
import { LEGACY_NEWS_FOLDER } from "@trafficflow/core/folder-name";
import type { ToastFn } from "../press/report.js";
import type { Translator } from "../text/translator.js";
import type { ScreenerSkipReason, ScreenerSuggestWire, ScreenerWirePage } from "./suggest-answers.js";
/* The decided-and-waiting shape, owned by the module that renders it. Type-only, so this does not
   close a runtime cycle with `screener-state.ts`, which reads this file's overlay type. */
import type { PendingDecision } from "./screener-state.js";
import type { SuggestStanding } from "./no-suggestion.js";
import { aiRefusalKey, clearedByAccess } from "../text/ai-refusal-copy.js";
import { useManagedService } from "../doors/managed-service.js";

/**
 * One sender's suggestion, in the vocabulary the rows already speak. All five piles appear
 * because all five are things `POST /screener/:id` can perform (it takes `dest`); the old
 * two-outcome collapse reported a model that said Receipts, Reads or Spam as "Screened out".
 * `screener` is the sixth value and NOT a filing: it is "leave this one where it is" — the
 * server's `hold`. The old denylist collapse dropped `ohmail/Screener` through to `ohbox` — the
 * classifier's own label for a first-contact stranger, i.e. every row here — so "Ohbox" showed
 * over a rationale asking for a human. A `screener` row is decidable by a PERSON, never a bulk:
 * applying it would move nothing and grant nothing.
 */
/**
 * WHICH FACT OHMAIL CHECKED DECIDED A SUGGESTION — the closed set, spelled here rather than
 * imported. `@trafficflow/core/mail` is the server's copy (`SenderReasonCode` in
 * `sender-check.ts`) and this graph may not load that barrel at all: it reaches mailparser and
 * node:crypto, which is the wall every browser-side type in this file already lives behind — the
 * same reason `SuggestSkipShown` is narrowed here instead of reusing the wire enum. One sentence
 * per code lives in the catalogue under `screener.aiReason`, and
 * `screener-sender-reason.test.tsx` pins this list, the catalogues and the renderer together so
 * the three cannot drift.
 */
export const REASON_CODES = [
  "impersonation",
  "campaign",
  "auth_fail",
  "brand_mismatch",
  "share_link",
  "personal_letter",
  "correspondent",
  "conversation",
] as const;
export type SenderReasonCode = (typeof REASON_CODES)[number];

export interface SenderSuggestion {
  dest: "ohbox" | "reads" | "receipts" | "screened" | "spam" | "screener";
  confidence: number;
  rationale: string;
  /**
   * OVERLAY ONLY: the mark of the mirror's suggestion for this sender when this answer landed here
   * (`suggestionMark`, `null` for none). Another mark on the mirror later is a newer purchase or a later
   * check of this one, and wins the join. Absent keeps the overlay winning, as before.
   */
  over?: string | null;
  /**
   * Why there is no answer, when there is none. A purchase does not always
   * come back with a verdict for every sender, and those rows used to
   * render blank — paid for, looking skipped, nothing saying why. It was
   * called `withheld`; the rename is the AI-OPEN ruling in the type system:
   * every remaining reason (balance ran out, AI off for the account, model
   * fault) is a fact about the RUN, fixed by pressing again later — never a
   * fact about the mail. Present ⇒ `dest` is `screener` and there is only
   * something to say; absent ⇒ an ordinary suggestion.
   */
  noAnswer?: SuggestSkipShown;
  modelSpam?: boolean;
  modelConfidence?: number;
  holdReason?: ScreenerHoldReason;
  holdDetail?: ScreenerHoldDetail;
  /**
   * WHICH FACT OHMAIL CHECKED DECIDED THIS — a closed set, so the row renders ONE sentence per
   * code out of its own catalogue. The server sends it only where a deterministic check bounded
   * the model's answer; absent on every ordinary sender, and an older server never sends it at
   * all, which is why it is optional and why nothing here defaults it to a code.
   */
  reasonCode?: SenderReasonCode;
  /** The brand named for `impersonation` — ohmail's dictionary word, never the sender's. */
  reasonBrand?: string;
  /** How many unrelated senders carried this subject, for `campaign`. */
  reasonCount?: number;
}

export type SuggestSkipShown = Exclude<ScreenerSkipReason, "not_held" | "attempts_exhausted">;

/** Suggestions known so far, keyed by {@link senderKey}. */
export type SuggestionOverlay = ReadonlyMap<string, SenderSuggestion>;

interface PricedChunk {
  readonly senders: string[];
  readonly ceiling: number;
  readonly grant: ScreenerQuoteGrant | undefined;
}

const pairKey = ({ sender, messageId }: ScreenerQuoteGrant["pairs"][number]): string =>
  JSON.stringify([senderKey(sender), messageId]);

function quoteChanged(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "suggest_quote_changed";
}

/** A changed representative can remove work from a confirmed chunk, but can never add to it. */
async function repriceApprovedChunk(
  chunk: string[],
  grant: ScreenerQuoteGrant,
  ceiling: number,
  price: (senders: string[]) => Promise<ScreenerSuggestWire>,
  maySend: () => boolean,
): Promise<{ senders: string[]; ceiling: number; grant: ScreenerQuoteGrant } | null> {
  const approved = new Set(grant.pairs.map(pairKey));
  let senders = chunk;
  let quote = await price(senders);
  const moved = new Set(
    quote.quoteGrant?.pairs
      .filter((pair) => !approved.has(pairKey(pair)))
      .map((pair) => senderKey(pair.sender)),
  );
  if (moved.size > 0) {
    senders = senders.filter((sender) => !moved.has(senderKey(sender)));
    if (senders.length === 0) return null;
    if (!maySend()) throw new Error("the suggestion run is no longer active");
    quote = await price(senders);
  }
  if (
    !maySend() ||
    typeof quote.quotedCredits !== "number" ||
    quote.quotedCredits > ceiling ||
    !quote.quoteGrant?.proof ||
    quote.quoteGrant.pairs.length !== quote.quoted ||
    quote.quoteGrant.pairs.some((pair) => !approved.has(pairKey(pair)))
  ) {
    throw new Error("the approved suggestions could not be quoted again");
  }
  return { senders, ceiling: quote.quotedCredits, grant: quote.quoteGrant };
}

export type SuggestPhase = "closed" | "pricing" | "ready" | "running";

/**
 * Which set an open ladder is bound to — the one thing that differs between
 * the two ways in. `new` covers senders with no answer yet; `again` covers
 * senders that already have one. They share every other moving part on
 * purpose — one phase, one quote, one press counter, one chunked purchase:
 * a second state machine for the re-ask would be a second implementation of
 * the spend rule. The two sets are disjoint by construction (`ai == null`
 * vs `ai != null` over one queue), so the mode is the whole difference.
 */
export type SuggestMode = "new" | "again";

/** The control, already bound to the senders it would act on. */
export interface SuggestBatchControl {
  /** The mounted account has no current consent answer. */
  disabled?: boolean;
  /** Waiting senders with no suggestion yet — how much there is to buy. */
  available: number;
  /**
   * Waiting senders that ALREADY have an answer — how much there is to ask about AGAIN.
   *
   * Not a second kind of purchase, and not priced differently: a re-ask is quoted by the same dry
   * run over the same endpoint, and the server prices it from what it is holding. A sender whose
   * representative message is unchanged is already bought, so it quotes 0 and answers from the
   * store; a sender whose newest mail arrived since is unbought, so it quotes and charges like any
   * other. Nothing here decides which — the ledger does, and this number is only how many senders
   * are eligible to be asked about.
   */
  resuggestable: number;
  retryable: number;
  /**
   * Waiting senders with NO REAL SUGGESTION — the filter chips' "none" group, holds included,
   * counted by the view's own selector (`acceptDestOf`) and handed in. The resting sentence
   * reads THIS, not `resuggestable`: "all N senders have a suggestion" once rested over a queue
   * whose chips read "No suggestion 17", because the sentence and the chips counted different
   * predicates. Defaults to zero, which keeps the sentence — the pre-field behaviour.
   */
  unanswered: number;
  /** Which of the two sets the currently open ladder covers. `new` while nothing is open. */
  mode: SuggestMode;
  /**
   * How many senders the OPEN LADDER draws from — {@link available} in `new`,
   * {@link resuggestable} in `again`.
   *
   * The view's "all N" label reads this and not `available`: labelled off the buy list, a re-ask
   * ladder over 74 senders would print "all 0" on its largest size, or print nothing at all and
   * make the top of the ladder unidentifiable.
   */
  pool: number;
  /**
   * Batch sizes offered for the snapshot. A first purchase may cover the whole queue and a re-ask
   * is capped at {@link MAX_SUGGEST_BATCH}. This is NOT one request's size: a chosen size larger than a
   * single request is priced and bought as several request-sized chunks, so the ladder can offer
   * more than one request's worth.
   */
  sizes: number[];
  /** The size currently chosen. */
  size: number;
  phase: SuggestPhase;
  /** The SERVER's quote for the current size. Null until the dry run answers. */
  quote: { senders: number; credits: number } | null;
  /** One sentence about the current state, already translated, or null when there is none. */
  notice: string | null;
  /**
   * How far a running purchase has got, as two numbers rather than a sentence. `notice` already
   * carries "3 of 40 suggested…", and a translated sentence is the wrong shape for a progress
   * bar — a surface that wanted a track had to parse English out of it. The numbers are
   * published beside the sentence, from the same two sources, at the same two points, so they
   * cannot disagree about a frame. `null` in every phase but `running`, and cleared — not left
   * at `{done: total}` — when the run finishes. `total` is the set the user consented to, not
   * chunks and not what the server quoted: a halted purchase must still show what it was aiming
   * at, or "8 of 8" reports a stopped run as complete.
   */
  progress: { done: number; total: number } | null;
  /**
   * WHY THE LAST RUN COULD NOT BUY, while that still stands — {@link ScreenerSuggestions.standing}.
   * The resting control says it: a refused automatic batch had a toast and nothing that stayed.
   * Optional: a host control that tracks no standing says nothing here.
   */
  standing?: SuggestStanding | null;
  /** Open the ladder over the senders with no answer yet. */
  open: () => void;
  /**
   * Open the SAME ladder over the senders that already have one.
   *
   * A separate entry point rather than a mode argument on {@link open}, because the two are
   * different affordances on screen with different labels and different counts, and the caller
   * that presses one must not be able to spell the other by accident. Everything after the press
   * is the one flow: quote, confirm, progress, summary.
   */
  openAgain: () => void;
  openRetry: () => void;
  choose: (size: number) => void;
  confirm: () => void;
  cancel: () => void;
}

/**
 * The opt-in's quote — what turning the automatic batch ON would cost,
 * before it is on. The automatic path has no dry run of its own, and the
 * licence for that is THIS: the cost was named when the setting was turned
 * on — a sentence that was a promise about a control that did not exist
 * until this one. It prices and stops; no `confirm` here on purpose: the
 * thing consented to is a SETTING, written through `useConsentState` so the
 * flag the spender reads and the flag the switch shows are one value — a
 * second writer is the beginning of the stale-OFF bug.
 */
export interface AutoOptInControl {
  /**
   * Is there a server to ask? {@link SuggestWire.configured}, and nothing else — false on any host
   * with no API base, which is every browser tab this app is served from without one.
   *
   * The row must not render at all where this is false. The flag cannot become true there —
   * `useConsentState` skips its fetch, and the automatic effect asks the same transport — so a
   * switch would be a control with nothing behind it, which is the defect this exists to avoid
   * rather than one it may create.
   */
  supported: boolean;
  /** The ceiling on one automatic batch — {@link AUTO_BATCH_SIZE}, never a literal in a view. */
  batchSize: number;
  /** Unsuggested senders waiting right now. The batch is the first {@link batchSize} of them. */
  available: number;
  /** `running` never occurs: this control buys nothing. */
  phase: Exclude<SuggestPhase, "running">;
  /** The SERVER's quote for the next batch. Null until the dry run answers — and no price, no consent. */
  quote: { senders: number; credits: number } | null;
  /** One translated sentence about the current state, or null. */
  notice: string | null;
  /** Price the next batch. Opens the confirm. */
  open: () => void;
  /** Abandon the confirm and discard any dry run still in flight. */
  cancel: () => void;
}

export interface ScreenerSuggestions {
  suggestions: SuggestionOverlay;
  /**
   * Decisions this install made that its organizer has not carried out yet
   * — the durable half. It rides this hook because this hook already makes
   * the one `GET /screener` a session makes; a second fetch of the same
   * page to read one more field would be a round trip bought to avoid a
   * seam. Not a suggestion: nothing here is bought, priced or spent, and
   * `useScreenerState` is the only consumer. Empty until the read lands,
   * and empty for ever where it fails or the server lacks the field — the
   * live half (a press in THIS session) is recorded by `useScreenerState`.
   */
  outstandingDecisions: readonly PendingDecision[];
  /**
   * The spend refusal a run last reported, or `null`. Read by the ROWS: a sender no run has
   * reached says "no suggestion yet", and "yet" is false on an account that may not spend — the
   * refusal arrived as a one-off toast under the batch that found it and every waiting row went on
   * promising an answer. `null` until a run has stopped or been refused, and `null` again once one
   * has not.
   */
  standing: SuggestStanding | null;
  /**
   * The senders a run of this control is buying now, by {@link senderKey}: a row says "a suggestion
   * is coming" only for one of these. A dry run is not a run.
   */
  inFlight: ReadonlySet<string>;
  /**
   * Put a standing into {@link standing} from somewhere that is not this hook — {@link absorb}'s twin,
   * for a host control that buys through its own copy of this machinery (the desktop's hosted door).
   */
  absorbStanding: (standing: SuggestStanding | null) => void;
  /**
   * Put answers into the overlay from somewhere that is not this hook.
   * There is exactly one overlay on screen — `useScreenerState` joins it
   * onto the rows, and the chips, the suggested count, "Apply all" and
   * Enter-accept all read it — so a host that buys suggestions its own way
   * must land them HERE or they are answers nothing can display (the
   * desktop's control is `apps/desktop/src/local-suggest.tsx`).
   * Deliberately the only seam of its kind: it adds no way to spend and no
   * way to decide — it shows rows already answered for.
   */
  absorb: (rows: Array<{ address: string; suggestion: SenderSuggestion }>) => void;
  /**
   * Bind the control to a sender list — the waiting rows with no
   * suggestion, in queue order. A function rather than a hook argument
   * because the list is computed by `useScreenerState`, which consumes
   * {@link suggestions}: passing it in would be a cycle. `resuggestable` is
   * the other half of the same queue — senders that already have an answer
   * — and a second parameter rather than a second call because the two
   * ladders share one phase, quote and press counter: two calls would mint
   * two controls over one state, each reporting the other's `pricing`. Omitted ⇒ no re-ask is offered.
   */
  forSenders: (
    addresses: string[],
    resuggestable?: string[],
    unanswered?: number,
    queueSettled?: boolean,
    options?: { readQueue?: boolean; retry?: readonly string[] },
  ) => SuggestBatchControl;
  /**
   * Bind the OPT-IN's quote to the same sender list.
   *
   * Takes the list explicitly rather than reading {@link forSenders}' captured queue, and that
   * is load-bearing: `forSenders` is called only inside the Screener branch of the shell's
   * render (`AppShell.tsx`), so on a tab that went straight to Settings the captured queue is
   * still empty. A quote read from it would say "0 senders · 0 credits" about a batch that is
   * about to buy ten — a lie in the direction of spending.
   */
  autoOptIn: (addresses: string[]) => AutoOptInControl;
}

/**
 * The two calls this hook makes, gathered into something a host can hand in. This module reaches a server
 * twice — it prices a set and it buys one — and the desktop renders this same client against an engine on
 * the same machine, addressed over a pipe: an install pointed at a hosted account has the allowance and
 * balance that make the control meaningful, not the browser's way of asking. The alternative — a second
 * control with its own quote, chunking and keys — is a second implementation of how money moves. What varies
 * is the four lines that carry bytes; when to price, what to consent to, chunk size, one key per chunk, halt
 * on first refusal are shared and cannot be forked. Methods are shaped like the hosted client's own, because
 * that is the web's own wire ({@link CLOUD_WIRE}), which its host hands in.
 */
export interface SuggestWire {
  /**
   * Is there a server to ask at all?
   *
   * Read rather than assumed: it decides whether the stored-answer read runs, whether the automatic
   * batch may fire, and whether the opt-in switch is offered. A host that answers false gets a
   * surface with no spend control on it, which is the correct posture where nothing could serve one.
   */
  configured: () => boolean;
  /** The server has said that it has no model: what was bought is still read, and nothing is asked for. */
  noModel?: boolean;
  /** What has ALREADY been bought, one page of it. Spends nothing. */
  list: (opts: { limit?: number; cursor?: string }) => Promise<ScreenerWirePage>;
  /**
   * Price a sender set (`dryRun`) or buy it.
   *
   * `idempotencyKey` belongs to ONE request and is the caller's, never this transport's: the thing
   * being made idempotent is one chunk of one purchase, so a transport that minted its own key
   * would make a retry of a lost answer into a second charge. `automatic` is the opt-in's unpressed
   * batch saying so, forwarded like `dryRun`: the server holds that request to the automatic rule.
   */
  suggest: (
    senders: string[],
    opts?: {
      dryRun?: boolean;
      idempotencyKey?: string;
      maxCredits?: number;
      quoteGrant?: string;
      automatic?: boolean;
      maySend?: () => boolean;
      relayGrant?: string | null;
    },
  ) => Promise<ScreenerSuggestWire>;
  /**
   * The sentence to show for a refusal this transport produced.
   *
   * On the wire it is the SERVICE's own words — no classifier connected, managed AI switched off,
   * no actions remaining — and each is a different, actionable fact that no status code carries. It
   * belongs to the transport because only the transport knows the shape its own failures arrive in;
   * re-deriving a taxonomy here is how somebody with an empty balance is told the model is down.
   */
  messageFor: (err: unknown, fallback: string) => string;
  /**
   * IS AI AVAILABLE ON THIS ACCOUNT RIGHT NOW — asked only to take a stale refusal DOWN, never
   * to decide whether to try.
   *
   * `true` means the account's own access verdict says AI is on; `false` means it says it is
   * off; `null` means this transport could not tell, which clears nothing. Optional, because a
   * transport that cannot ask is a transport whose refusals simply keep clearing on the next
   * press — the behaviour every surface had before this existed.
   */
  aiAvailable?: () => Promise<boolean | null>;
}

/**
 * NO WIRE: the host named none. Nothing is configured, so the hook asks nothing by itself; a call that reaches it
 * all the same is refused here, and nothing is dialled: not the page's own session either.
 */
const notBought = (): Promise<never> =>
  Promise.reject(new Error("ohmail: no suggestion wire stands behind this shell"));
const NO_WIRE: SuggestWire = {
  configured: () => false,
  list: notBought,
  suggest: notBought,
  messageFor: (_err, fallback) => fallback,
};

/**
 * The per-request cap — the 413 boundary — to assume before the server has
 * published its own. `GET /screener` answers `suggestable.maxPerRequest`
 * and that number wins the moment it arrives; this is the ceiling assumed
 * if the read has not landed. Deliberately AT OR BELOW the server's real
 * cap (`MAX_SUGGEST_SENDERS`, 50): guessing high costs a 413 on a chunk
 * that had already quoted a price. It is not the size a request actually
 * carries — that is the smaller {@link SUGGEST_CHUNK_SIZE}; a request is
 * bounded by the lower of the two.
 */
const ASSUMED_MAX_PER_REQUEST = 25;

/**
 * How many senders one request actually carries — the latency budget, distinct from the 413 cap. The request must finish inside
 * one serverless invocation (60 s) at ~2 s of model time per sender. The server now buys in bounded lanes (`SUGGEST_LANES`; the
 * credit gate still serialises on the balance row), measured at 15 senders 30.3 s → 6.1 s and 50 senders 100.8 s → 20.2 s — so
 * forty is ~16 s. This constant is the FALLBACK, fifteen: safe against a server that still buys serially (a rollout or rollback
 * can pair this client with the previous server, where forty is ~80 s — killed by the deadline with a partly debited purchase;
 * both servers publish `maxPerRequest: 50`, so the cap cannot tell them apart). The forty comes off the wire as
 * `suggestable.recommendedPerRequest`: the server that can take it is the one that says so. The ladder is split into requests
 * of the lowest of the three numbers, each of which completes.
 */
export const SUGGEST_CHUNK_SIZE = 15;

/**
 * HOW MANY PRICE CHECKS ONE RUN KEEPS IN THE AIR. A queue of two hundred senders was priced a chunk
 * at a time, each dry run waiting for the one before; they spend nothing, so four go at once and the
 * sum is the same chunks' quotes. The purchase stays a chunk at a time: a press that invalidates it
 * must leave no later chunk on the wire, and the model calls inside each chunk already run in the
 * server's lanes (`SUGGEST_LANES` in the screener service).
 */
export const SUGGEST_PRICE_LANES = 4;

/** Runs `work` over `items`, at most `lanes` at once, in order; starts none once `halt()` says so. */
async function inLanes<T>(
  items: readonly T[],
  lanes: number,
  work: (item: T, index: number) => Promise<void>,
  halt: () => boolean,
): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length && !halt()) {
      const i = next++;
      await work(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(lanes, items.length) }, lane));
}

/**
 * The sizes offered, before clamping. The small end is watchable, the large end drains a
 * backlog: 10/25/50 to try a handful and see, 100/200/400 to clear a real first-contact pile
 * in one authorised purchase. Every one of these is still priced by a server dry run before it
 * can be pressed. The last size is the snapshot's full size for a first ask and at most
 * {@link MAX_SUGGEST_BATCH} for a re-ask. A size above one request is NOT dropped: it is
 * bought as several request-sized chunks (see {@link SuggestBatchControl.confirm}).
 */
const OFFERED_SIZES = [10, 25, 50, 100, 200, 400];

/**
 * The most one authorised purchase may buy — the ladder's ceiling, above the per-request cap. A
 * purchase and a request are different sizes: one request is bounded by {@link
 * SUGGEST_CHUNK_SIZE} and the server's cap; a purchase is delivered as a sequence of them.
 * Clamping the ladder to one request's worth is what an earlier control did — and stretching
 * the request to fit a bigger ladder pushed it past the invocation's deadline. A chosen size
 * larger than one request is split into chunks that each fit; the full set is still priced
 * first (the sum of the chunk quotes), so consent is to the whole and spend never exceeds that
 * sum. The top of {@link OFFERED_SIZES}.
 */
export const MAX_SUGGEST_BATCH = 400;

/** How much of the queue one hydration reads. A `cost: read` page; it spends nothing. */
const HYDRATE_LIMIT = 200;

/**
 * The floor between two stored-suggestion reads, and the window a queue gain waits before its
 * read. One number for both on purpose: the read is free but not weightless, and the gain's wait
 * is what lets a single read catch the purchase the worker makes seconds after a sender arrives —
 * reading at the gain would ask before the answer exists and nothing would trigger a second look.
 */
export const HYDRATE_DEBOUNCE_MS = 10_000;

/**
 * How many senders one automatic batch buys — the opt-in's entire spend per Screener open. Ten,
 * not the endpoint's fifty and not the manual ladder's top: the automatic path spends without a
 * press, so its bound has to be a number somebody can live with being wrong about — a rounding
 * error against the smallest tier's monthly allowance. A backlog drains ten at a time across
 * visits rather than in one four-figure purchase nobody authorised (the reason the endpoint
 * demands an explicit list). Also why the flag needs no per-period ceiling on the account: only
 * a person opening the Screener can spend automatically, at most this much per open.
 */
export const AUTO_BATCH_SIZE = 10;

function autoBatchOf(queue: readonly string[]): string[] {
  return queue.slice(0, AUTO_BATCH_SIZE);
}

/* The spend announcement. A purchase changes a number OTHER surfaces show —
 * the remaining AI allowance, one line under the control that spent it.
 * That line reads `GET /billing/subscription`, is injected, fetches once on
 * mount, and nothing remounts it when a sibling spends — so it claimed the
 * session-start balance until a reload. The narrowest fix is a
 * notification, not a shared store: listeners only need "re-read", no state
 * crosses the seam, the shell holds no billing knowledge. Module scope
 * rather than context (no component contains both ends); `subscribe`
 * returns its own unsubscribe. Not a poll: it fires only after a request
 * that actually moved money. */
const creditListeners = new Set<() => void>();

/**
 * Be told when a purchase in this client has just changed the account's AI balance.
 *
 * @returns the unsubscribe, so `useEffect(() => onCreditsSpent(fn), [fn])` is the whole wiring.
 */
export function onCreditsSpent(listener: () => void): () => void {
  creditListeners.add(listener);
  return () => {
    creditListeners.delete(listener);
  };
}

/**
 * Fire the listeners. Copied before iterating (a listener may unsubscribe from inside itself) and
 * each call is isolated — a surface that throws while refreshing must not fail the purchase that
 * has already succeeded.
 */
function announceSpend(): void {
  for (const listener of [...creditListeners]) {
    try {
      listener();
    } catch {
      /* a display's failure is not a purchase's failure */
    }
  }
}

/**
 * THE TWO READERS THE RUN SAYS ITS SENTENCES THROUGH, handed by whoever mounts it: the catalogue's `screener`
 * namespace (the notices, the progress, the done line) and `aiRefusal` (the refusals every surface shares). The
 * sentences are chosen here; the run binds no text package of its own.
 */
export interface SuggestText {
  screener: Translator;
  aiRefusal: Translator;
}

export function useScreenerSuggestions(opts: {
  /** Is the Screener on screen? Hydration is deferred until it is. */
  active: boolean;
  /**
   * HAS THIS ACCOUNT OPTED IN to buying suggestions without a press (mail 0040)?
   *
   * Optional, and absent means NO. Every host that has no server — the demo, the desktop shell —
   * omits it, and so does a shell whose `GET /consent` failed. The default has to be the one that
   * spends nothing, because the alternative is a fetch error that costs money.
   */
  autoSuggest?: boolean;
  toast: ToastFn;
  /** The readers of its sentences: see {@link SuggestText}. */
  text: SuggestText;
  /**
   * HOW THIS HOOK REACHES A SERVER: the host's own wire (see {@link SuggestWire}), or `"none"` where the host buys
   * no suggestions. REQUIRED, with no wire of this hook's own: a default here listed, priced and bought through the
   * page's own session for a host that had named no wire. Over `"none"` nothing is configured: no stored answer is
   * read, the automatic batch never fires, the opt-in is not offered, and a press is refused here without a dial.
   *
   * The only thing a host may substitute. It carries bytes and nothing else: the price, the
   * consent, the chunk size and the per-chunk key are decided above it and are the same on every
   * surface that supplies one.
   */
  wire: SuggestWire | "none";
  /** Mounted hosts supply the current scope's live consent check. */
  permission?: {
    known: boolean;
    version: number;
    grant: (automatic: boolean) => number | null;
    relayGrant?: string | null;
  };
  /**
   * WHERE ANSWERS LAND WHEN THE OVERLAY ON SCREEN IS SOMEBODY ELSE'S.
   *
   * There is exactly one suggestion overlay in a rendered client, and the rows, the suggested
   * count, "Apply all" and Enter-accept all read it. A host that mounts this hook BESIDE that
   * overlay rather than owning it — a control handed into the shell, holding its own copy of this
   * machinery — must push what it buys into the real one or it has paid for chips nothing can
   * draw. Called with the same rows {@link ScreenerSuggestions.absorb} takes, so the two ends of
   * that seam speak one vocabulary.
   */
  publish?: (rows: Array<{ address: string; suggestion: SenderSuggestion }>) => void;
  /**
   * WHERE THE STANDING LANDS WHEN THE ROWS ON SCREEN ARE SOMEBODY ELSE'S — {@link publish}'s twin for
   * {@link ScreenerSuggestions.standing}. A control handed into the shell refused by the server must
   * tell the shell's rows, or they go on promising a suggestion the next run cannot buy.
   */
  publishStanding?: (standing: SuggestStanding | null) => void;
  /**
   * The mark of the mirror's newest suggestion for a sender (`mirrorSuggestionMarkOf`), stamped on every
   * overlay entry as it lands, so whatever the mirror receives later wins the join.
   */
  mirrorSuggestionOf?: (address: string) => string | null;
}): ScreenerSuggestions {
  const t = opts.text.screener;
  const metered = useManagedService();
  const { active, toast } = opts;
  const permissionKnown = opts.permission?.known !== false;
  const permissionVersion = opts.permission?.version ?? 0;
  const relayGrant = opts.permission?.relayGrant;
  // Each run supplies its original version so a newer grant cannot authorize an older request.
  const canRequest = useStableCallback(
    (version: number, automatic: boolean = false) =>
      (opts.permission ? opts.permission.grant(automatic) : 0) === version,
  );
  const autoSuggest = opts.autoSuggest === true && permissionKnown;
  const wire = opts.wire === "none" ? NO_WIRE : opts.wire;

  const [suggestions, setSuggestions] = useState<SuggestionOverlay>(() => new Map());
  const [phase, setPhase] = useState<SuggestPhase>("closed");
  /**
   * Which set the open ladder covers. Set by whichever entry point opened it, and reset to `new`
   * on cancel so a closed control never reports a mode nothing is bound to.
   *
   * It selects the sender list for `price` and `confirm`, and it selects the wording. It does NOT
   * select a price, an endpoint or an idempotency scheme — there is one of each, and the whole
   * point of routing the re-ask through here is that it cannot acquire a second.
   */
  const [mode, setMode] = useState<SuggestMode>("new");
  const [snapshot, setSnapshot] = useState<string[] | null>(null);
  const [size, setSize] = useState(0);
  const [quote, setQuote] = useState<{ senders: number; credits: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /**
   * IS THE LINE ON SCREEN A REFUSAL AN ACCESS READ COULD LIFT — the arming condition, and the
   * only thing that makes the effect below ask anything at all.
   *
   * Held apart from `notice` rather than derived from it: `notice` also carries progress, prices
   * and "these senders already have a suggestion", and a sentence is not a state. Nothing asks
   * while this is false, which is every moment of an ordinary session.
   */
  const [refused, setRefused] = useState(false);
  /** See {@link SuggestBatchControl.progress}. Written beside `notice`, never derived from it. */
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [maxPerRequest, setMaxPerRequest] = useState(ASSUMED_MAX_PER_REQUEST);
  /**
   * WHY EVERY UNANSWERED ROW HAS NO ANSWER — see {@link ScreenerSuggestions.standing}. A run that
   * stops on the spend gate is reporting a condition, not an event: it will stop at the same place
   * next time. Set when a run stops or is refused — answered or thrown — and cleared when one
   * finishes without stopping, which is the only evidence this client gets that the condition has
   * lifted (an access read also lifts the two refusals it describes).
   */
  const [standing, setStanding] = useState<SuggestStanding | null>(null);
  /**
   * THE SENDERS A RUN OF THIS CONTROL IS BUYING NOW — the only licence for "a suggestion is coming"
   * (ruled): an opt-in alone promised it on an account whose runs are all refused.
   * Keyed like the overlay; a dry run is not a run, since no suggestion comes of it.
   */
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(() => new Set<string>());
  /** The standing as last written, for the access read below, which must not close over state. */
  const standingNow = useRef<SuggestStanding | null>(null);
  /** The ONE writer: this hook's rows, and the host's when the rows are somebody else's. */
  const writeStanding = useStableCallback((next: SuggestStanding | null) => {
    standingNow.current = next;
    setStanding(next);
    link.current.publishStanding?.(next);
  });
  /** See {@link ScreenerSuggestions.absorbStanding}: written here, never published back. */
  const absorbStanding = useStableCallback((next: SuggestStanding | null) => {
    standingNow.current = next;
    setStanding(next);
  });
  /** See {@link ScreenerSuggestions.outstandingDecisions} — read off the one page fetch below. */
  const [outstanding, setOutstanding] = useState<readonly PendingDecision[]>([]);
  /**
   * The server's own recommended request size, or `null` until one has said — see
   * {@link SUGGEST_CHUNK_SIZE}. `null` and not a default, so "this server has not told me" is
   * distinguishable from "this server recommends the fallback"; an older server never says.
   */
  const [recommendedPerRequest, setRecommendedPerRequest] = useState<number | null>(null);
  /**
   * The opt-in confirm's state, held apart from the manual control's three fields above.
   *
   * One object rather than three `useState`s so the phase and the price it belongs to can never
   * be painted from different renders — `ready` with a stale `quote` is the frame that shows a
   * pressable button under the wrong number.
   */
  const [optIn, setOptIn] = useState<{
    phase: AutoOptInControl["phase"];
    quote: { senders: number; credits: number } | null;
    notice: string | null;
  }>({ phase: "closed", quote: null, notice: null });

  /**
   * Everything a stale answer must not be allowed to overwrite.
   *
   * `run` counts presses: a dry run for 10 senders that resolves AFTER the user has switched
   * to 50 must not paint the price of 10 under the label "50". Compared on arrival, discarded
   * when it does not match.
   */
  const io = useRef({
    run: 0,
    permissionVersion,
    quotedPermission: permissionVersion,
    optInPermission: permissionVersion,
    /** The server's grants and ceilings, in the original request's chunk order. */
    quotedChunks: [] as PricedChunk[],
    /**
     * When the last stored-suggestion read STARTED (epoch ms), and the instant the queue last
     * gained a sender this session had not seen. Together they schedule the re-read below: never
     * two reads inside {@link HYDRATE_DEBOUNCE_MS}, and a gain waits its whole window — the
     * purchase it exists to catch happens seconds after the row appears. This replaced a
     * once-per-session latch (`hydrated`), under which anything the worker bought after the
     * first open was invisible until a reload.
     */
    lastHydrateAt: 0,
    queueGainAt: 0,
    /**
     * Has {@link forSenders} ever been handed a SETTLED queue? The Screener's first derivation
     * is deferred past first paint (`screener-state.ts`), so the queue's first settled delivery
     * is the activation set arriving late — the activation read already covers it — and not a
     * sender gain. Before this flag, that delivery armed `queueGainAt` and bought a debounced
     * re-read the eager shape never made. False until the first settled delivery, per session.
     */
    queueEverSettled: false,
    /**
     * The auto latch — the whole safety of the automatic path. `autoFired` goes true before the request
     * leaves, so a re-render, a StrictMode second pass, or a warming mirror cannot buy a second batch; it
     * resets when the Screener goes away, making the unit "one batch per open". `autoDisarmed` is the
     * refusal latch the reset gives a job: on a 402/ 409/503 the automatic path stops for the session —
     * without it an empty balance issues one doomed request per visit. The two were briefly redundant
     * (`autoFired` never reset, so removing the second latch left the suite GREEN — recorded because an
     * unwatchable guard is not evidence; the fix gave each a distinct reachable state). `queue` is the
     * last bound sender list, recorded during render for the effect.
     */
    autoFired: false,
    autoDisarmed: false,
    queue: [] as string[],
    /**
     * The opt-in quote's OWN press counter, deliberately not `run`.
     *
     * The two flows are reachable from different views and must not cancel each other: sharing
     * `run` would mean opening the Settings confirm silently discards a purchase the Screener
     * has in flight, and a purchase discarded after the request left is money spent with the
     * answer thrown away.
     */
    optInRun: 0,
    /**
     * The automatic batch's own counter — deliberately not `run`; sharing `run` was the
     * self-cancellation bug. The batch fires asynchronously, gated on `hydrateSettled`, and an
     * owner who opens the Screener and presses Suggest is inside that window: the batch's
     * `++run` invalidated the in-flight manual purchase, whose `await` saw the moved counter
     * and discarded itself WITHOUT clearing `running` — the button spun forever, and worked on
     * the next visit ("fails once, works on retry"). The two are independent purchases with
     * independent keys; neither result may discard the other.
     */
    autoRun: 0,
  });

  useEffect(() => {
    const revoked = io.current.permissionVersion !== permissionVersion;
    io.current.permissionVersion = permissionVersion;
    if (permissionKnown && !revoked) return;
    io.current.optInRun++;
    setOptIn({ phase: "closed", quote: null, notice: null });
    if (phase === "running") return;
    io.current.run++;
    io.current.quotedChunks = [];
    setPhase("closed");
    setMode("new");
    setSnapshot(null);
    setQuote(null);
    setNotice(null);
    setRefused(false);
  }, [permissionKnown, permissionVersion, phase]);

  /**
   * Bumped when the ACTIVE queue gains a sender this session has not seen — at most once per
   * sender, guarded by `seenKeys`, so it can never loop. Two consumers: the automatic batch
   * (the original job — on a cold tab `forSenders` is called with an empty list several times,
   * and an effect keyed only on `active` would look once, find nothing and never look again),
   * and the stored-suggestion re-read below, for which a gain is the signal that an answer may
   * be about to exist. Gains are counted only while the Screener is on screen: a sender who
   * arrived while it was away is covered by the activation read, and counting them here would
   * put the first open's catch-up behind a debounce it does not owe.
   */
  const [queueReady, setQueueReady] = useState(0);
  const seenKeys = useRef(new Set<string>());

  /** True once the stored-suggestion hydration has SETTLED, either way. See its `finally`. */
  const [hydrateSettled, setHydrateSettled] = useState(false);

  /**
   * `toast` and `t` held in a ref, so the automatic effect does not depend
   * on their identity. Not a micro-optimisation: `useTranslations` returns
   * a fresh function every render and a parent may pass a fresh `toast`
   * arrow, so listing either re-runs the effect every render — the batch
   * stays safe (the latch), but the cold-mirror behaviour then works by
   * accident off the parent's render churn. Measured: with these in the
   * deps, deleting the `setQueueReady` bump left the suite GREEN; with them
   * in a ref, that deletion goes red — the assertion the test claims to make.
   */
  const notify = useRef({ toast, t, metered });
  notify.current = { toast, t, metered };

  /**
   * The transport and the overlay sink, HELD IN A REF for the reason `notify` above is.
   *
   * Both are things a caller may build inline — an object literal, an arrow — so listing either in
   * the automatic batch's dependency array would re-run that effect on every render of the parent
   * and make the cold-mirror retrigger below work by accident rather than by design. The effects
   * read `link.current`; the dependency list stays the four signals it claims to be.
   */
  const link = useRef({
    wire,
    active,
    publish: opts.publish,
    publishStanding: opts.publishStanding,
    mirrorSuggestionOf: opts.mirrorSuggestionOf,
  });
  link.current = {
    wire,
    active,
    publish: opts.publish,
    publishStanding: opts.publishStanding,
    mirrorSuggestionOf: opts.mirrorSuggestionOf,
  };
  /**
   * THE SENTENCE FOR A REFUSAL, IN THE READER'S LANGUAGE WHERE THERE IS ONE.
   *
   * The three refusals every deployment can produce — no actions left, AI switched off, AI
   * unavailable — come out of the catalogue by their `code`; the server's English `message` is
   * for a log, and rendering it verbatim is what put an English sentence on a German screen.
   * Everything else still keeps the transport's own words: a host with no classifier connected
   * has a fact to state that no code here carries.
   */
  const tAi = opts.text.aiRefusal;
  const whyFor = useStableCallback((err: unknown, fallback: string): string => {
    const key = aiRefusalKey(err);
    if (key !== null) return tAi(key);
    // A refusal this client produced has no server voice to borrow — see {@link clientRefusalKey}.
    // `t` through the ref for the reason the ref exists: it is a new function every render.
    const here = clientRefusalKey(err);
    if (here !== null) return notify.current.t(here);
    return link.current.wire.messageFor(err, fallback);
  });
  /** Held for the effect below, which may not read a `useCallback` that changes every render. */
  const say = useRef(whyFor);
  say.current = whyFor;

  /**
   * NO STICKY FALSE STATE — a refusal line comes down when the account says AI is available.
   * A sentence about an account is re-asked against the account; it used to stand until the
   * next press, which a person does not necessarily make.
   *
   * NOT A POLL: it asks once when the line goes up and again when the tab returns to the
   * foreground. While no refusal stands it registers a listener and asks nothing, a transport
   * with no `aiAvailable` asks nothing at all, and `insufficient_credits` never arms it — no
   * access read describes a balance (`clearedByAccess`).
   */
  useEffect(() => {
    if (!refused) return;
    let alive = true;
    const ask = (): void => {
      void (async () => {
        const available = await link.current.wire.aiAvailable?.();
        // `true` ONLY. `false` is the account confirming the refusal, `null`/absent is a
        // transport that could not tell — and clearing a line on "I do not know" is how the
        // false state gets replaced by a different false state.
        if (!alive || available !== true) return;
        setNotice(null);
        setRefused(false);
        // The rows' reason comes down with the line, for the two refusals an access read speaks to.
        if (standingNow.current === "ai_disabled" || standingNow.current === "ai_unavailable")
          writeStanding(null);
        // RE-ARMED. The automatic path disarms itself on a refusal so it cannot flood a wall;
        // the wall is what just came down, so leaving it disarmed would trade a stale sentence
        // for a silently dead setting.
        io.current.autoDisarmed = false;
      })();
    };
    ask();
    if (typeof document === "undefined")
      return () => {
        alive = false;
      };
    const onVisible = (): void => {
      if (document.visibilityState === "visible") ask();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refused, writeStanding]);

  const merge = useStableCallback((rows: Array<{ address: string; suggestion: SenderSuggestion }>) => {
    if (rows.length === 0) return;
    // OUT TO THE HOST'S OVERLAY FIRST, when there is one. Absent on every surface that owns its
    // own — see the option — so this line changes nothing for the client this file ships in.
    link.current.publish?.(rows);
    const over = link.current.mirrorSuggestionOf;
    setSuggestions((prev) => {
      const next = new Map(prev);
      for (const r of rows) {
        next.set(senderKey(r.address), over ? { ...r.suggestion, over: over(r.address) } : r.suggestion);
      }
      return next;
    });
  });

  /**
   * Read what has already been bought — on EVERY Screener activation and once per queue GAIN.
   * A `cost: read` page; it spends nothing. Under the old once-per-session latch anything the
   * worker bought after the first open was invisible until a reload. NOT A POLL: a read runs
   * only on a discrete trigger, triggers cannot cause themselves (a read only removes senders
   * from the unsuggested queue), and no two reads start inside {@link HYDRATE_DEBOUNCE_MS}.
   * An activation catches up at once; a gain waits its whole window — the purchase it exists to
   * catch happens seconds after the row appears. ONE page: the server's queue is `date desc`
   * like the list on screen, so a page covers the front of both.
   */
  const readStored = useStableCallback(async (alive: () => boolean): Promise<void> => {
    if (!alive()) return;
    io.current.lastHydrateAt = Date.now();
    try {
      const page = await link.current.wire.list({ limit: HYDRATE_LIMIT });
      if (!alive()) return;
      if (page.suggestable?.maxPerRequest) setMaxPerRequest(page.suggestable.maxPerRequest);
      /* THE SENDERS THIS PAGE LEFT OUT, and why. `list()` excludes a sender whose decision is
           waiting on another install, so without this field the exclusion is a disappearance: a
           press made in a previous session takes the sender out of the queue and nothing on
           screen accounts for them. Read off the SAME page rather than fetched separately —
           it is a property of this response, and a second request for it would be a round trip
           bought to avoid a seam. An older server sends nothing and the surface shows nothing. */
      setOutstanding(
        (page.pendingDecisions ?? []).map((d) => ({
          subject: d.subject,
          scope: d.scope,
          decidedAt: d.decidedAt,
          /* THE PAGE DOES NOT NAME THE HOLDER — it is a property of the MAILBOX and this is a
               list of senders. The unnamed sentence is what renders, which is the honest one:
               this install knows a decision is outstanding and not which machine owes it. A
               press made in THIS session carries the name, because the answer to that press
               did. */
          holder: null,
          ...(d.state !== undefined ? { state: d.state } : {}),
          ...(d.refusedReason !== undefined ? { refusedReason: d.refusedReason } : {}),
        })),
      );
      // A NUMBER, not a truthy read of an optional field: an older server omits it entirely and
      // must leave the fallback standing, and a nonsense value must not become a chunk size.
      const rec = (page.suggestable as { recommendedPerRequest?: unknown } | undefined)
        ?.recommendedPerRequest;
      if (typeof rec === "number" && Number.isFinite(rec) && rec >= 1)
        setRecommendedPerRequest(Math.floor(rec));
      merge(
        page.items
          .filter((i) => i.aiSuggestion != null)
          .map((i) => ({
            address: i.sender.address,
            suggestion: toSuggestion(i.aiSuggestion!),
          })),
      );
    } catch {
      // A failed read leaves the surface exactly as it was — rows without chips, which is
      // the state it already renders honestly. Nothing is claimed, so nothing is said.
    } finally {
      // SETTLED, not "succeeded". The automatic batch waits on this so it does not buy answers
      // the account already owns — but a hydration that FAILED must not block it for ever,
      // because the stored-skip is the server's job anyway and a re-ask for a stored answer is
      // free (`charged: 0`). So both outcomes release the gate; only the ordering is bought.
      if (alive()) setHydrateSettled(true);
    }
  });

  /**
   * THE ACTIVATION READ — the catch-up. It runs the moment the Screener comes on screen, on the
   * microtask queue and never behind a timer tick (the first open's hydration is the path every
   * surface exercises), delayed only by the spacing floor when the last read was under
   * {@link HYDRATE_DEBOUNCE_MS} ago. It CONSUMES any pending queue gain: what a gain would have
   * asked for, this read answers.
   */
  useEffect(() => {
    if (!active || !link.current.wire.configured()) return;
    let cancelled = false;
    io.current.queueGainAt = 0;
    const delay = Math.max(0, io.current.lastHydrateAt + HYDRATE_DEBOUNCE_MS - Date.now());
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (delay === 0) void readStored(() => !cancelled);
    else
      timer = setTimeout(() => {
        void readStored(() => !cancelled);
      }, delay);
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [active, readStored]);

  /**
   * THE QUEUE-GAIN READ — one look, a full window after a sender this session had not seen
   * joined the ACTIVE queue. The wait is the point: the purchase this read exists to catch (the
   * worker's, made on the ingest that minted the row) happens seconds after the row appears, so
   * reading at the gain would ask before the answer exists and nothing would trigger a second
   * look. Consumed on arming, so it cannot re-fire; the activation read consumes it too.
   */
  useEffect(() => {
    if (!active || !link.current.wire.configured()) return;
    const gainAt = io.current.queueGainAt;
    if (gainAt === 0) return;
    io.current.queueGainAt = 0;
    let cancelled = false;
    const dueAt = Math.max(gainAt, io.current.lastHydrateAt) + HYDRATE_DEBOUNCE_MS;
    const timer = setTimeout(
      () => {
        void readStored(() => !cancelled);
      },
      Math.max(0, dueAt - Date.now()),
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, queueReady, readStored]);

  /**
   * The automatic batch — one per mounted Screener, only when the account opted in. Everything
   * this path may do is buy suggestions: it reaches {@link SuggestWire.suggest} and nothing
   * else — no branch can call `POST /screener/:id`, write a rule or move a message, which keeps
   * the opt-in an opt-in to WORK rather than to a decision
   * (`test/screener-auto-suggest.test.tsx` watches the calls). No dry run in front of it, the
   * one difference from the manual control: the cost was named when the setting was turned on,
   * and the batch is bounded by {@link AUTO_BATCH_SIZE}, so the figure quoted then is the one
   * that applies.
   */
  useEffect(() => {
    if (!active) {
      // LEAVING RE-ARMS THE BATCH, BUT NEVER THE REFUSAL. Coming back to the Screener is the
      // event the opt-in is scoped to, so the next visit may buy the next few senders; a refusal
      // is a standing condition and must not be re-tested on every visit. Two latches, one reset.
      io.current.autoFired = false;
      return;
    }
    if (!autoSuggest || !canRequest(permissionVersion, true) || !link.current.wire.configured()) return;
    if (!hydrateSettled) return;
    if (io.current.autoFired || io.current.autoDisarmed) return;
    const set = autoBatchOf(io.current.queue);
    if (set.length === 0) return;
    // LATCHED BEFORE THE AWAIT. Set after it, two effect passes racing each other both read
    // false and both buy — and the second batch is money nobody asked for.
    io.current.autoFired = true;
    // The batch's OWN counter (`autoRun`), never the manual control's `run` — see the ref's
    // comment. This effect fires mid-way through a manual purchase on the ordinary path, and a
    // shared counter made it silently discard that purchase.
    const run = ++io.current.autoRun;
    flying(setInFlight, set, true);
    void (async () => {
      try {
        const maySend = () =>
          link.current.active && io.current.autoRun === run && canRequest(permissionVersion, true);
        const idempotencyKey = newKey();
        const res = await suggestWithBackoff(
          () => link.current.wire.suggest(set, { idempotencyKey, automatic: true, relayGrant, maySend }),
          maySend,
        ).finally(() => flying(setInFlight, set, false));
        if (io.current.autoRun !== run) return;
        merge([
          ...res.suggestions.map((s) => ({ address: s.sender, suggestion: toSuggestion(s) })),
          ...toSkips(res.skipped),
          ...toStopped(set, res),
        ]);
        writeStanding(standingOfStop(res.stopped));
        // SAID OUT LOUD, every time, even though nobody pressed anything. This is the "visible
        // after the fact" half of the opt-in: money moved, so the same sentence the manual
        // purchase shows is shown here. A spend the user only discovers on their next invoice is
        // the failure mode the setting exists to avoid, not one it is licensed to create. It YIELDS:
        // nobody pressed for it, so it waits behind the "Undone" or outcome the person's act raised.
        notify.current.toast(summarize(res, notify.current.t, notify.current.metered), { yields: true });
      } catch (err) {
        if (io.current.autoRun !== run || (isBusyDatabase(err) && !link.current.active)) return;
        // DISARM, DO NOT RETRY — for a refusal a SERVER stated. See the latch's own comment and
        // {@link disarmsAutoSuggest}: a standing condition is a wall, a client-side refusal is
        // not, and disarming on the second one stopped the pass for a browser that had only
        // lost its owner marker.
        if (disarmsAutoSuggest(err)) io.current.autoDisarmed = true;
        // THE ROWS HEAR IT TOO. A refusal that THROWS never reaches the answered branch above, so
        // without this every waiting row said "a suggestion is coming" under a 402 toast.
        const stood = standingOfRefusal(err);
        if (stood !== null) writeStanding(stood);
        const why = say.current(err, notify.current.t("suggest.failed"));
        // ARMED FOR THE CLEAR: this line is a claim about the account, and an access read that
        // contradicts it must take it down (see the effect below).
        if (clearedByAccess(err)) setRefused(true);
        // TOASTED, NOT ONLY NOTICED — and the distinction was found by a test rather than by
        // reading. `notice` is painted INSIDE the suggest panel, which on this path nobody
        // opened, so setting it alone left a refused automatic purchase completely invisible: the
        // user turned a setting on, it silently did nothing, and the only way to find out was to
        // notice the absence of chips. A setting that fails quietly is the failure mode this
        // whole feature is supposed to avoid, so the refusal goes through the same channel the
        // success does. `notice` is set as well, for the panel they may open next.
        setNotice(why);
        notify.current.toast(why);
      }
    })();
    // Eligibility follows the open state, consent, hydration and queue. Read copy and toast
    // through `notify` so unrelated render changes do not restart the automatic run.
  }, [
    active,
    autoSuggest,
    canRequest,
    permissionVersion,
    relayGrant,
    hydrateSettled,
    queueReady,
    merge,
    writeStanding,
  ]);

  /**
   * Deliberately NOT memoised. It is called during render and closes over every piece of the
   * control's state, so a `useCallback` would need all of them in its dependency array —
   * including `quote`, a fresh object every render — and the one it would silently get wrong
   * is `phase`: a stale closure keeps reporting "pricing" after the price has landed, and the
   * confirm button never becomes pressable. Building a small object per render is cheaper
   * than the class of bug that memoising it invites.
   */
  const forSenders = (
    addresses: string[],
    resuggestable: string[] = [],
    unanswered = 0,
    /**
     * Is this delivery a DERIVED queue? True everywhere but the shell's pre-settle renders,
     * where the deferred first derivation has not run and the list is withheld rather than
     * empty ({@link ScreenerState.queueSettled}). Defaulted true so every caller that derives
     * eagerly — the tests' harnesses — keeps the eager contract unchanged.
     */
    queueSettled = true,
    { readQueue = false, retry = [] }: { readQueue?: boolean; retry?: readonly string[] } = {},
  ): SuggestBatchControl => {
    // The automatic batch's only view of the queue: the UNSUGGESTED list
    // alone, deliberately not widened to `resuggestable`. The automatic
    // path spends without a press; its entire licence is "the cost was
    // named when the setting was turned on" — a figure quoted over senders
    // with no answer yet. Including re-ask senders would spend, unpressed,
    // on a batch nobody priced; the re-ask stays manual. A ref write during
    // render is safe here (schedules nothing, changes no output); the
    // alternative — a hook argument — is the cycle `forSenders` exists to avoid.
    const failures = new Set(retry);
    io.current.queue = addresses.filter((sender) => !failures.has(sender));
    // One state write per RENDER that brings senders this session has not seen, and only while
    // the Screener is on screen — see `queueReady`. Each key bumps at most once ever, so the
    // write cannot recur for the same queue and the effects it feeds cannot loop.
    if (active) {
      let gained = false;
      for (const a of addresses) {
        const k = senderKey(a);
        if (seenKeys.current.has(k)) continue;
        seenKeys.current.add(k);
        gained = true;
      }
      if (gained) {
        /* THE FIRST SETTLED DELIVERY IS THE ACTIVATION SET, NOT A GAIN — the deferred first
           derivation lands after the mount effects, so the activation read can no longer consume
           its `queueGainAt` the way it consumes an eager first render's. It still bumps
           `queueReady` (the automatic batch re-arms on it); only the debounced gain read — a
           second wire read the eager shape never made here — is withheld. */
        if (io.current.queueEverSettled) io.current.queueGainAt = Date.now();
        setQueueReady((n) => n + 1);
      }
      if (queueSettled) io.current.queueEverSettled = true;
    }
    const target = snapshot ?? (mode === "again" ? resuggestable : addresses);
    const sizes = batchSizes(target.length, mode === "again" ? MAX_SUGGEST_BATCH : target.length);
    const chosen = sizes.includes(size) ? size : (sizes[sizes.length - 1] ?? 0);

    /**
     * One request carries at most this many senders — the lowest of the server's recommended
     * size (`suggestable.recommendedPerRequest`; {@link SUGGEST_CHUNK_SIZE}'s fallback on an
     * older server) and the 413 cap ({@link maxPerRequest}; {@link ASSUMED_MAX_PER_REQUEST}
     * until read). The cap is only the 413 boundary; the budget is what fits one serverless
     * invocation, the smaller of the two in production — a cap-sized request would classify
     * past the deadline and return nothing (the frozen "0 of N"). Larger prices and purchases
     * split via `chunksOf`, always in queue order, so a chunk is a contiguous prefix.
     */
    const chunkSize = Math.max(1, Math.min(maxPerRequest, recommendedPerRequest ?? SUGGEST_CHUNK_SIZE));
    const chunksOf = (set: string[]): string[][] => {
      const out: string[][] = [];
      for (let i = 0; i < set.length; i += chunkSize) out.push(set.slice(i, i + chunkSize));
      return out;
    };

    /**
     * Price the first `n` of `from` on the SERVER — no model, no debit, nothing stored. Priced
     * in request-sized chunks and SUMMED — the same chunks the purchase will use, so the number
     * on screen is the exact ceiling the purchase honours; every chunk checks the press counter
     * on arrival, so a size changed mid-flight discards the half-summed price. `from` and `kind`
     * are ARGUMENTS, not reads of `target`/`mode`: `openAgain` calls `setMode("again")` and
     * prices in the same handler, where `mode` is still `new` in the closure. A quote of ZERO is
     * a real answer: the server prices only what it is not already holding, so an unchanged
     * re-ask is honestly free; `kind` picks the right sentence.
     */
    const price = (n: number, from: string[], kind: SuggestMode) => {
      if (!canRequest(permissionVersion)) return;
      io.current.quotedPermission = permissionVersion;
      const set = from.slice(0, n);
      if (set.length === 0) {
        setPhase("ready");
        setQuote({ senders: 0, credits: 0 });
        setNotice(t(kind === "again" ? "suggest.nothingAgain" : "suggest.nothing"));
        return;
      }
      // Captured ONCE. Never re-bumped inside the loop — a per-chunk bump would make each chunk
      // invalidate the next one's check (the self-cancellation shape, inside one price).
      const run = ++io.current.run;
      setPhase("pricing");
      setQuote(null);
      setNotice(null);
      // A PRESS IS THE OTHER EVIDENCE. Whatever this run answers replaces the line, so the arm
      // comes down with it — including for `insufficient_credits`, which no access read speaks to.
      setRefused(false);
      io.current.quotedChunks = [];
      void (async () => {
        const chunks = chunksOf(set);
        const priced: Array<{
          senders: string[];
          ceiling: number;
          grant: ScreenerQuoteGrant | undefined;
          quoted: number;
        }> = [];
        // The first refusal, said once every chunk in the air has answered.
        let refusal: (() => void) | null = null;
        const live = () => io.current.run === run && canRequest(permissionVersion);
        await inLanes(
          chunks,
          SUGGEST_PRICE_LANES,
          async (chunk, i) => {
            let res;
            try {
              res = await wire.suggest(chunk, { dryRun: true, relayGrant, maySend: live });
            } catch (err) {
              refusal ??= () => {
                setPhase("ready");
                setQuote(null);
                // The server's own sentence. Every refusal on this path — no classifier
                // connected, AI switched off, no credits — already has a true one, and a second
                // taxonomy here is how a user gets told the wrong reason.
                setNotice(whyFor(err, t("suggest.failed")));
                if (clearedByAccess(err)) setRefused(true);
                const stood = standingOfRefusal(err);
                if (stood !== null) writeStanding(stood);
              };
              return;
            }
            // NO PRICE, NO PURCHASE — for ANY chunk. A server that answers without `quotedCredits`
            // (one deployed before the field existed, reached in the minutes between two deploys)
            // leaves part of the cost unknown, and an unknown cost is not one a person can consent
            // to. One unpriceable chunk makes the WHOLE set unpriceable rather than partly guessed;
            // the confirm stays disabled because `quote` is null.
            const grant = res.quoteGrant;
            if (
              typeof res.quotedCredits !== "number" ||
              (res.quoted > 0 &&
                (typeof grant?.proof !== "string" ||
                  !grant.proof ||
                  !Array.isArray(grant.pairs) ||
                  grant.pairs.length !== res.quoted))
            ) {
              refusal ??= () => {
                setPhase("ready");
                setQuote(null);
                setNotice(t("suggest.failed"));
              };
              return;
            }
            priced[i] = { senders: chunk, ceiling: res.quotedCredits, grant, quoted: res.quoted };
          },
          () => refusal !== null || !live(),
        );
        if (!live()) return;
        if (refusal !== null) {
          (refusal as () => void)();
          return;
        }
        let senders = 0;
        let credits = 0;
        for (const { senders: chunk, ceiling, grant, quoted } of priced) {
          senders += quoted;
          credits += ceiling;
          io.current.quotedChunks.push({ senders: chunk, ceiling, grant });
        }
        if (io.current.run !== run) return;
        setPhase("ready");
        setQuote({ senders, credits });
        const noSuggestion =
          kind === "new"
            ? "suggest.nothing"
            : n < from.length
              ? "suggest.nothingAgainSelected"
              : "suggest.nothingAgain";
        setNotice(senders === 0 ? t(noSuggestion) : null);
      })();
    };

    const openOn = (kind: SuggestMode, from: string[]) => {
      if (!canRequest(permissionVersion)) return;
      const limit = kind === "again" ? MAX_SUGGEST_BATCH : from.length;
      const start = Math.min(from.length, limit);
      setSnapshot([...from]);
      setMode(kind);
      setSize(start);
      price(start, from, kind);
    };

    const openAll = () => {
      if (!readQueue) {
        openOn("new", addresses);
        return;
      }
      if (!canRequest(permissionVersion)) return;
      const run = ++io.current.run;
      const current = () => io.current.run === run && canRequest(permissionVersion);
      io.current.quotedPermission = permissionVersion;
      io.current.quotedChunks = [];
      setSnapshot([]);
      setMode("new");
      setPhase("pricing");
      setQuote(null);
      setNotice(null);
      setRefused(false);
      void (async () => {
        // Keep the local queue's order and add older server-only senders. Each page names its own
        // unadvised held senders. Freeze the set before pricing so later arrivals cannot enlarge it.
        const senders = new Set(addresses);
        const advised = new Set(resuggestable);
        const visited = new Set<string>();
        let cursor: string | undefined;
        do {
          const page = await wire.list({ limit: HYDRATE_LIMIT, cursor });
          if (!current()) return;
          for (const entry of page.suggestable.senders) {
            const sender = senderKey(entry);
            if (!advised.has(sender)) senders.add(sender);
          }
          cursor = page.nextCursor ?? undefined;
          if (cursor && visited.has(cursor)) throw new Error("the Screener queue repeated a page");
          if (cursor) visited.add(cursor);
        } while (cursor);
        openOn("new", [...senders]);
      })().catch((err) => {
        if (!current()) return;
        setPhase("ready");
        setNotice(whyFor(err, t("suggest.failed")));
      });
    };

    const quotedRun = io.current.run;
    const quoteCurrent = io.current.quotedPermission === permissionVersion;
    return {
      disabled: !permissionKnown,
      available: addresses.length || (readQueue ? Math.max(0, unanswered) : 0),
      resuggestable: resuggestable.length,
      retryable: retry.length,
      unanswered,
      mode,
      pool: target.length,
      sizes,
      size: chosen,
      phase: quoteCurrent || phase === "running" ? phase : "closed",
      quote: quoteCurrent ? quote : null,
      notice,
      progress,
      standing,
      open: openAll,
      openAgain: () => openOn("again", resuggestable),
      openRetry: () => openOn("new", [...retry]),
      choose: (n: number) => {
        setSize(n);
        // `target`/`mode` and not arguments here: `choose` is only reachable from an open ladder,
        // so the render that drew the button it was pressed on already settled the mode.
        price(n, target, mode);
      },
      cancel: () => {
        // A CONFIRMED PURCHASE IS NOT CANCELLED: what it was charged for is drawn and said when it answers.
        if (phase === "running") return;
        io.current.run++;
        setPhase("closed");
        setSnapshot(null);
        setQuote(null);
        setNotice(null);
        setRefused(false);
        setProgress(null);
        // Back to the ordinary ladder. A closed control that still reported `again` would draw the
        // re-ask's wording over the next press, whichever button opened it.
        setMode("new");
      },
      /**
       * Buy the chosen set — in request-sized chunks, halting on the first that stops or fails.
       * Consent is to the whole (priced above as the sum of chunk quotes); the money rules, in order:
       * ONE idempotency key PER CHUNK — a retry replays that chunk's answer, a re-press re-buys only
       * chunks that never landed (landed ones answer `duplicate`, cost 0); a shared key would make
       * chunk 2 replay chunk 1's response. `run` is captured once and checked per chunk on arrival —
       * a newer price aborts the loop (a cancel does not: what was charged is kept), and it is never
       * re-bumped inside it (self-cancellation moved inside one purchase). Chips land incrementally; a
       * stopped or thrown chunk halts the loop, the summary names what actually charged, spend never
       * exceeds the quote.
       */
      confirm: () => {
        const chunks = io.current.quotedChunks;
        if (chunks.length === 0 || phase !== "ready" || quote === null || quote.senders === 0) return;
        if (!quoteCurrent || quotedRun !== io.current.run || !canRequest(permissionVersion)) return;
        const run = ++io.current.run;
        const total = quote.senders;
        const approved = new Set(chunks.flatMap(({ grant }) => (grant?.pairs ?? []).map(pairKey)));
        const completed = new Set<string>();
        setPhase("running");
        setNotice(t("suggest.progress", { done: 0, total }));
        // The same fact as the sentence above, in the shape a track can render. Written HERE and
        // not derived from `notice`, so a locale that reorders the numbers cannot change it.
        setProgress({ done: 0, total });
        void (async () => {
          const gotSuggestions: ScreenerSuggestWire["suggestions"] = [];
          const gotSkipped: Array<{ reason: string }> = [];
          let charged = 0;
          let stopped: "out_of_credits" | "over_quote" | "spend_unavailable" | undefined;
          /**
           * The LATEST balance the server reported, across the chunks of one purchase.
           *
           * Last-write-wins rather than first, because each chunk's read happens after that
           * chunk's spend: the newest answer is the one that describes the account as it stands
           * when the summary is shown. Left `undefined` when no chunk carried the field, which
           * is what an unmetered deployment produces — and `summarize` then omits the clause
           * instead of inventing a figure.
           */
          let remainingCredits: number | undefined;
          for (const { senders: chunk, ceiling, grant } of chunks) {
            if (io.current.run !== run || !canRequest(permissionVersion)) break;
            let res;
            try {
              // A zero-price-count chunk can return cached answers using its empty grant.
              // An older server without a grant for an empty chunk offers nothing to dispatch.
              if (grant === undefined) continue;
              flying(setInFlight, chunk, true);
              const maySend = () => io.current.run === run && canRequest(permissionVersion);
              const buy = (senders: string[], maxCredits: number, proof: string) => {
                const idempotencyKey = newKey();
                return suggestWithBackoff(
                  () =>
                    wire.suggest(senders, {
                      idempotencyKey,
                      relayGrant,
                      maySend,
                      maxCredits,
                      quoteGrant: proof,
                    }),
                  maySend,
                );
              };
              try {
                res = await buy(chunk, ceiling, grant.proof);
              } catch (err) {
                if (!quoteChanged(err) || !maySend()) throw err;
                const repriced = await repriceApprovedChunk(
                  chunk,
                  grant,
                  ceiling,
                  (senders) => wire.suggest(senders, { dryRun: true, relayGrant, maySend }),
                  maySend,
                ).catch(() => {
                  throw err;
                });
                if (!repriced) continue;
                res = await buy(repriced.senders, repriced.ceiling, repriced.grant.proof);
              } finally {
                flying(setInFlight, chunk, false);
              }
            } catch (err) {
              // Stale — a newer press owns the state; paint nothing.
              if (io.current.run !== run) return;
              // HALT on the first chunk that threw. Keep what earlier chunks bought (money moved
              // for them and their chips are already on screen) and show the server's sentence.
              setPhase("ready");
              // A HALTED RUN IS NOT AN IN-FLIGHT ONE. Leaving the track at "8 of 40" under a
              // sentence that says the run stopped would be two surfaces disagreeing about the
              // same event, with the moving one winning the reader's attention.
              setProgress(null);
              if (quoteChanged(err)) {
                setQuote(null);
                io.current.quotedChunks = [];
              }
              const why = quoteChanged(err) ? t("suggest.quoteChanged") : whyFor(err, t("suggest.failed"));
              // The rows it never reached wait on the same refusal — see {@link standingOfRefusal}.
              const stood = standingOfRefusal(err);
              if (stood !== null) writeStanding(stood);
              // A HALTED RUN STILL SPENT. Announced before the toast, so the allowance line and
              // the summary describe the same account at the same moment.
              if (charged > 0) announceSpend();
              if (gotSuggestions.length > 0) {
                setNotice(t("suggest.stoppedAt", { done: completed.size, total, reason: why }));
                toast(
                  summarize(
                    {
                      suggestions: gotSuggestions,
                      charged,
                      skipped: gotSkipped,
                      // Whatever the last chunk that ANSWERED reported. The chunk that threw said
                      // nothing about the balance, and a run that stopped part-way is exactly when
                      // "how much is left" is worth stating.
                      ...(typeof remainingCredits === "number" ? { remainingCredits } : {}),
                    },
                    t,
                    metered,
                  ),
                );
              } else {
                // ARMED ONLY WHERE THE REFUSAL IS THE WHOLE LINE. The branch above says
                // "Suggested 10 of 12" first, and an access read lifting the refusal is no
                // reason to erase the report of what was bought — clearing that sentence threw
                // away the only record of a halted run's purchases.
                setNotice(why);
                if (clearedByAccess(err)) setRefused(true);
              }
              return;
            }
            // Stale — a newer press owns the state; keep nothing from this chunk.
            if (io.current.run !== run) return;
            // Chips land NOW, before the next chunk is bought.
            merge([
              ...res.suggestions.map((s) => ({ address: s.sender, suggestion: toSuggestion(s) })),
              ...toSkips(res.skipped),
              // The rest of THIS chunk, when the gate stopped part-way through it.
              ...toStopped(chunk, res),
            ]);
            for (const answer of res.suggestions) {
              const key = pairKey(answer);
              if (approved.has(key)) completed.add(key);
            }
            gotSuggestions.push(...res.suggestions);
            gotSkipped.push(...res.skipped);
            charged += res.charged;
            if (!res.deferred) stopped ??= res.stopped;
            if (typeof res.remainingCredits === "number") remainingCredits = res.remainingCredits;
            setNotice(t("suggest.progress", { done: completed.size, total }));
            setProgress({ done: completed.size, total });
            // HALT on the first chunk the gate stopped part-way: the balance is exhausted, so
            // every later chunk would stop too. What this chunk bought stays; the summary says so.
            if (res.stopped && !res.deferred) break;
          }
          if (io.current.run !== run) return;
          // The run reached its end: either it stopped on the gate (and every row it never asked
          // about is waiting on the same refusal) or it did not, which is this client's only
          // evidence that an earlier refusal has lifted.
          writeStanding(standingOfStop(stopped));
          setPhase("closed");
          setSnapshot(null);
          setNotice(null);
          setRefused(false);
          // CLEARED, not left at `{done: total}`. A full track that never goes away is a claim
          // that work is still in flight; the completed run's numbers are in the toast.
          setProgress(null);
          // ONCE PER RUN, not once per chunk: the balance a person acts on is the one this
          // purchase ended at, and a re-read per chunk would be N requests to show N−1 numbers
          // nobody had time to read. Guarded on `charged`, so a run the gate refused outright
          // (nothing bought, nothing debited) does not send every listener to the server.
          if (charged > 0) announceSpend();
          toast(
            summarize(
              {
                suggestions: gotSuggestions,
                charged,
                ...(stopped ? { stopped } : {}),
                skipped: gotSkipped,
                ...(typeof remainingCredits === "number" ? { remainingCredits } : {}),
              },
              t,
              metered,
            ),
          );
        })();
      },
    };
  };

  /**
   * Deliberately NOT memoised, for the reason {@link forSenders} gives: it closes over `optIn`,
   * so a `useCallback` would need it in the dependency array and the one it would get wrong is
   * the phase — a stale closure keeps reporting `pricing` after the price landed and the confirm
   * never becomes pressable.
   */
  const autoOptIn = (addresses: string[]): AutoOptInControl => {
    const open = () => {
      if (!canRequest(permissionVersion)) return;
      io.current.optInPermission = permissionVersion;
      // The batch's own set and the batch's own rule, so the quote prices exactly what it buys.
      const set = autoBatchOf(addresses);
      // NOTHING TO BUY IS ANSWERED LOCALLY, not by the server. `parseSenderSet` 400s on an empty
      // list, so asking would turn "your Screener is empty" into "that setting did not save".
      // The setting is still turnable on from here — an empty queue today says nothing about the
      // senders it will hold next week, which is the whole point of an automatic batch.
      if (set.length === 0) {
        io.current.optInRun++;
        setOptIn({ phase: "ready", quote: { senders: 0, credits: 0 }, notice: t("suggest.nothing") });
        return;
      }
      const run = ++io.current.optInRun;
      setOptIn({ phase: "pricing", quote: null, notice: null });
      void (async () => {
        try {
          const res = await wire.suggest(set, {
            dryRun: true,
            automatic: true,
            relayGrant,
            maySend: () => io.current.optInRun === run && canRequest(permissionVersion),
          });
          if (io.current.optInRun !== run || !canRequest(permissionVersion)) return;
          // NO PRICE, NO CONSENT — the same rule the manual control states, and it has to be
          // restated here rather than shared because this is the flow that authorises EVERY
          // later batch rather than one. A server too old to carry `quotedCredits` leaves the
          // cost unknown, and the confirm stays disabled because `quote` is null. Multiplying
          // the count by an assumed per-sender price is the guess the field exists to remove.
          if (typeof res.quotedCredits !== "number") {
            setOptIn({ phase: "ready", quote: null, notice: t("suggest.failed") });
            return;
          }
          setOptIn({
            phase: "ready",
            quote: { senders: res.quoted, credits: res.quotedCredits },
            notice: res.quoted === 0 ? t("suggest.nothing") : null,
          });
        } catch (err) {
          if (io.current.optInRun !== run) return;
          // The server's own sentence — no classifier connected, AI switched off, no credits.
          // A second taxonomy here is how a user with an empty balance is told the model is down.
          setOptIn({ phase: "ready", quote: null, notice: whyFor(err, t("suggest.failed")) });
          const stood = standingOfRefusal(err);
          if (stood !== null) writeStanding(stood);
        }
      })();
    };

    const quoteCurrent = io.current.optInPermission === permissionVersion;
    return {
      supported: wire.configured(),
      batchSize: AUTO_BATCH_SIZE,
      available: addresses.length,
      phase: quoteCurrent ? optIn.phase : "closed",
      quote: quoteCurrent ? optIn.quote : null,
      notice: quoteCurrent ? optIn.notice : null,
      open,
      cancel: () => {
        io.current.optInRun++;
        setOptIn({ phase: "closed", quote: null, notice: null });
      },
    };
  };

  // `merge` is the whole of `absorb`, exposed rather than reimplemented — see the interface.
  return {
    suggestions,
    absorb: merge,
    forSenders,
    autoOptIn,
    outstandingDecisions: outstanding,
    standing,
    inFlight,
    absorbStanding,
  };
}

/**
 * The sizes to offer for a queue of `available` senders under a per-request cap.
 *
 * Always ends with the largest single request that is possible, so "everything you can buy in
 * one go" is one press rather than arithmetic the user performs. Sizes at or above that are
 * dropped rather than clamped: two buttons reading 25 and 50 that both buy 12 is worse than
 * one button reading 12.
 */
export function batchSizes(available: number, maxPerRequest: number): number[] {
  const cap = Math.min(Math.max(0, available), Math.max(1, maxPerRequest));
  if (cap === 0) return [];
  const out = OFFERED_SIZES.filter((n) => n < cap);
  out.push(cap);
  return out;
}

/**
 * The server's answer, as a destination — or the absence of one. `no` is
 * `screened`, not `spam`: a screened-out sender's mail goes to
 * `ohmail/Screened` and stays reversible — reading a low-confidence "no" as
 * spam would quarantine a stranger on the model's word. SWITCHED, not a
 * ternary: `decision === "yes" ? "ohbox" : "screened"` is the shape that
 * turns a new wire value into a silent decline — every `hold` would have
 * filed to Screened with no code changed and no test to notice; an
 * exhaustive switch makes the third answer a compile error.
 */
/**
 * The five piles a folder answer maps to, and the only place that mapping is written.
 *
 * `ohmail/Screener` is deliberately absent: it is not a pile a decision files to, it is the queue
 * the sender is already in, so it falls through to `screener` — the no-action arm — along with any
 * label this table does not know.
 */
const VIEW_DEST: Record<string, SenderSuggestion["dest"]> = {
  INBOX: "ohbox",
  "ohmail/News": "reads",
  // The News pile's pre-0.22 spelling, still on stored suggestions — same pile.
  [LEGACY_NEWS_FOLDER]: "reads",
  "ohmail/Receipts": "receipts",
  "ohmail/Screened": "screened",
  "ohmail/Quarantine": "spam",
};

/**
 * Exported for the desktop control, which buys the same answers over its own transport and must
 * read them with the SAME table. A second copy of this mapping is a second place for a new wire
 * value to be silently declined into "Screened", which is the defect the switch below records.
 */
export function toSuggestion(a: {
  decision: "yes" | "no" | "hold";
  destination?: string;
  confidence: number;
  rationale: string;
  id?: string;
  learnedReason?: "webinar";
  reasonCode?: string;
  reasonBrand?: string;
  reasonCount?: number;
  failed?: true;
  modelSpam?: boolean;
  modelConfidence?: number;
  holdReason?: ScreenerHoldReason;
  holdDetail?: ScreenerHoldDetail;
}): SenderSuggestion {
  if (a.failed) return { dest: "screener", confidence: 0, rationale: "", noAnswer: "model_unavailable" };
  // The reason travels with the answer and is never invented here: an unknown code is dropped
  // rather than rendered, so a server ahead of this client shows the suggestion without a
  // sentence instead of a raw token.
  const why = (REASON_CODES as readonly string[]).includes(a.reasonCode ?? "")
    ? {
        reasonCode: a.reasonCode as SenderReasonCode,
        ...(a.reasonBrand ? { reasonBrand: a.reasonBrand } : {}),
        ...(typeof a.reasonCount === "number" ? { reasonCount: a.reasonCount } : {}),
      }
    : {};
  // A `hold` is a non-answer whatever folder travels beside it, so it is read first and the
  // destination is never consulted. Letting a folder outrank the hold is how the surface would
  // start naming a pile for a sender the model explicitly declined to place.
  const evidence = {
    ...(a.holdReason ? { holdReason: a.holdReason } : {}),
    ...(a.holdDetail ? { holdDetail: a.holdDetail } : {}),
    ...(a.modelConfidence !== undefined ? { modelConfidence: a.modelConfidence } : {}),
    ...(a.modelSpam ? { modelSpam: true } : {}),
    ...(a.id ? { id: a.id } : {}),
    ...(a.learnedReason === "webinar" ? { learnedReason: a.learnedReason } : {}),
  };
  if (a.decision === "hold") {
    return { dest: "screener", confidence: a.confidence, rationale: a.rationale, ...why, ...evidence };
  }

  // THE SERVER'S OWN ANSWER, when it sends one. An older server does not, and the fallback below
  // is the two-way reading this function used to be — never a guessed folder. A client that filled
  // in "Reads" because the server said "no" would be inventing advice nobody bought.
  const named = a.destination ? VIEW_DEST[a.destination] : undefined;
  const dest: SenderSuggestion["dest"] = named ?? (a.decision === "yes" ? "ohbox" : "screened");
  return { dest, confidence: a.confidence, rationale: a.rationale, ...why, ...evidence };
}

/**
 * The senders a run could not answer for, as overlay entries.
 *
 * `not_held` has no row to carry a chip. `attempts_exhausted` applies to one message,
 * so it does not become part of the sender's overlay.
 */
/**
 * THE SENDERS A STOPPED RUN NEVER REACHED — the reason, on their own rows.
 *
 * A run that stops on the gate returns suggestions for the senders it got to and NOTHING for the
 * rest, so every unreached row fell back to "No suggestion yet for this sender" — a promise, on
 * an account that cannot buy one. A subscription that may not spend is a STANDING condition, so
 * that sentence stood on every waiting sender indefinitely while the real fact arrived only as a
 * one-off toast under the batch that discovered it. The copy for both stop reasons already exists
 * (`aiSkip.*`); only the rows were missing it.
 */
export function toStopped(
  asked: readonly string[],
  res: {
    suggestions: Array<{ sender: string }>;
    skipped: Array<{ sender: string }>;
    stopped?: SuggestSkipShown;
  },
) {
  if (!res.stopped) return [];
  const answered = new Set<string>([
    ...res.suggestions.map((x) => x.sender.toLowerCase()),
    ...res.skipped.map((x) => x.sender.toLowerCase()),
  ]);
  const reason = res.stopped;
  return asked
    .filter((a) => !answered.has(a.toLowerCase()))
    .map((address) => ({
      address,
      suggestion: { dest: "screener" as const, confidence: 0, rationale: "", noAnswer: reason },
    }));
}

export function toSkips(skipped: Array<{ sender: string; reason: ScreenerSkipReason }>) {
  return skipped
    .filter((s) => s.reason !== "not_held" && s.reason !== "attempts_exhausted")
    .map((s) => ({
      address: s.sender,
      suggestion: {
        dest: "screener" as const,
        confidence: 0,
        rationale: "",
        noAnswer: s.reason as SuggestSkipShown,
      },
    }));
}

/** What one completed purchase actually did, said in numbers. */
function summarize(
  res: {
    suggestions: unknown[];
    charged: number;
    stopped?: "out_of_credits" | "over_quote" | "spend_unavailable";
    remainingCredits?: number;
    skipped: Array<{ reason: string }>;
  },
  t: (key: string, values?: Record<string, string | number>) => string,
  /* An unmetered host charges nothing, so the done line counts suggestions and no credits. */
  metered: boolean,
): string {
  // The "N senders held back from the model" clause was here, counting `withheld` skips. Both the
  // reason and its sentence are gone with the AI-OPEN ruling; a run can no longer hold anything
  // back on the strength of what the mail looks like, so there is no count to state.
  const parts = [
    metered
      ? t("suggest.doneCount", { count: res.suggestions.length, credits: res.charged })
      : t("suggest.doneCountUnmetered", { count: res.suggestions.length }),
    // ── WHAT IS LEFT, ONLY WHEN THE SERVER SAID SO ────────────────────────────────────────
    //
    // `typeof === "number"` and never `res.remainingCredits ?? …`: the field is absent on an
    // unmetered deployment and on a hosted one whose balance read failed, and 0 is a real
    // balance with a real sentence. The clause is omitted rather than guessed, and nothing here
    // derives it — a client that computed `known - charged` would be keeping a second ledger
    // that goes wrong on a renewal, a refund, an expiry or a second tab. The side that moves
    // the money is the side that names it.
    typeof res.remainingCredits === "number" ? t("suggest.remaining", { count: res.remainingCredits }) : null,
    res.stopped === "out_of_credits" ? t("suggest.stoppedCredits") : null,
    // The QUOTE's own stop, and it is not a money refusal: the account is funded and the run
    // reached the number the person pressed. Saying "credits ran out" here would be a bill
    // for a bound they chose.
    res.stopped === "over_quote" ? t("suggest.stoppedOverQuote") : null,
    res.stopped === "spend_unavailable" ? t("suggest.stoppedUnavailable") : null,
  ].filter(Boolean);
  return parts.join(" ");
}

/**
 * A REFUSAL THIS CLIENT PRODUCED, AND THE `screener` KEY THAT SAYS SO IN THE READER'S LANGUAGE.
 *
 * The panel renders `notice` under a comment promising whatever the server said, and a refusal
 * that never reached a server was going through it verbatim. The account gate throws three of
 * these — its three states, three codes — and each deserves its own sentence, because the one
 * that matters most tells a person their window can be recovered by reloading it.
 */
/**
 * The server client's code for "we never reached the server" (its `OFFLINE_CODE`). Spelled here because this file
 * names no server client; the twins' test holds the two equal.
 */
export const UNREACHED_CODE = "network_unreachable";

const CLIENT_REFUSALS: Readonly<Record<string, string>> = {
  owner_absent: "suggest.refusedOwnerAbsent",
  owner_signed_out: "suggest.refusedOwnerSignedOut",
  owner_mismatch: "suggest.refusedOwnerMismatch",
  [UNREACHED_CODE]: "suggest.refusedOffline",
};

/**
 * WAS THIS REFUSAL MADE ON THIS SIDE OF THE WIRE? READ OFF THE VALUE ITSELF.
 *
 * The server client stamps every error it throws with what the response was (`wire.coded`: did our own envelope
 * say this?) beside its `code`, and one it built itself (the account gate's three, the dead network) carries
 * `coded: false`. The mark is read by shape, as `ai-refusal-copy.ts` reads `code`, so this file names no
 * transport's error class: a refusal without the mark (a bridge's own class, a bare `Error`) is not one of these,
 * and neither is one whose envelope a server wrote.
 */
function madeOnThisSide(err: unknown): err is { code: string; wire: { coded: false } } {
  const e = err as { code?: unknown; wire?: { coded?: unknown } | null } | null | undefined;
  return typeof e?.code === "string" && e.wire?.coded === false;
}

export function clientRefusalKey(err: unknown): string | null {
  if (!madeOnThisSide(err)) return null;
  return CLIENT_REFUSALS[err.code] ?? "suggest.refusedHere";
}

/**
 * MAY THIS REFUSAL DISARM THE AUTOMATIC PASS FOR THE MOUNT?
 *
 * The latch exists for a STANDING condition a server stated — no credits, AI off, no classifier
 * — where retrying is a flood against a wall. A refusal this client produced is not that: the
 * account gate's is undone by the next page load, and disarming on it meant a browser that had
 * merely lost its marker also stopped preparing suggestions, silently, for the whole mount.
 * Anything that does not carry that mark keeps the old answer: the desktop bridge's refusals come
 * off a wire this client cannot inspect.
 */
export function disarmsAutoSuggest(err: unknown): boolean {
  return !madeOnThisSide(err) && !isBusyDatabase(err);
}

function isBusyDatabase(
  err: unknown,
): err is { status: 503; code: "db_busy"; retryAfterMs?: number; retryable?: boolean } {
  const refusal = err as { status?: unknown; code?: unknown } | null;
  return refusal?.status === 503 && refusal.code === "db_busy";
}

/** Retry a busy pool under the same key while the original consent still holds. */
async function suggestWithBackoff(
  send: () => Promise<ScreenerSuggestWire>,
  maySend: () => boolean,
): Promise<ScreenerSuggestWire> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (err) {
      if (!isBusyDatabase(err) || err.retryable === false || attempt >= 2 || !maySend()) throw err;
      const base = Math.max(500, err.retryAfterMs ?? 0);
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(30_000, base * 2 ** attempt)));
      if (!maySend()) throw err;
    }
  }
}

/**
 * THE STANDING A THROWN REFUSAL LEAVES — see {@link SuggestStanding}. Only a refusal a SERVER stated
 * speaks for the account (the rule {@link disarmsAutoSuggest} keeps), and only one carrying a status:
 * a bridge that never answered says nothing about it. The envelope's code picks the reason; every
 * other refusal the route has (a mailbox organized elsewhere, a verification wall) is `refused`.
 */
export function standingOfRefusal(err: unknown): SuggestStanding | null {
  if (!disarmsAutoSuggest(err)) return null;
  if (typeof (err as { status?: unknown } | null | undefined)?.status !== "number") return null;
  switch (aiRefusalKey(err)) {
    case "insufficientCredits":
      return "no_budget";
    case "aiDisabled":
      return "ai_disabled";
    case "aiUnavailable":
      return "ai_unavailable";
    case "noModel":
      return "no_model";
    default:
      return "refused";
  }
}

/** Mark `senders` as being bought, or no longer: {@link ScreenerSuggestions.inFlight}'s one writer. */
function flying(
  set: (f: (prev: ReadonlySet<string>) => ReadonlySet<string>) => void,
  senders: readonly string[],
  on: boolean,
): void {
  set((prev) => {
    const next = new Set(prev);
    for (const s of senders) {
      if (on) next.add(senderKey(s));
      else next.delete(senderKey(s));
    }
    return next;
  });
}

/** The standing an ANSWERED run leaves: the gate's stop, or none — the quote's own stop was funded. */
export function standingOfStop(
  stopped: "out_of_credits" | "over_quote" | "spend_unavailable" | undefined,
): SuggestStanding | null {
  if (stopped === "out_of_credits") return "no_budget";
  return stopped === "spend_unavailable" ? "spend_unavailable" : null;
}

/**
 * A fresh idempotency key.
 *
 * `crypto.randomUUID` is present in every browser this app supports and in jsdom; the
 * fallback is for a runtime that lacks it, where a merely unique-enough key is still better
 * than sending none — an absent key means a lost response is retried as a second purchase.
 */
function newKey(): string {
  const c = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (c?.randomUUID) return c.randomUUID();
  return `scn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
