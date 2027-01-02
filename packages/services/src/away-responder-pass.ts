import { and, asc, desc, eq, exists, gt, gte, inArray, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import {
  checkBackgroundWrite,
  awayReplies, awayResponders, awaySenderState, folderState, mailboxes, messageBodies, messages,
  AccountErasedError, MailboxErasedError, fenceErased,
  type Tx,
} from "@trafficflow/db";
import {
  awayEligibility, awayNormalizeAddress, awayTextHash, createLogger, endedAtGreeting, isDeliveryReport,
  mintMessageId, replySubject, SendNotSubmitted, SentCopyAppendFailed,
  type AwayAudience, type AwaySuppression, type Logger, type SendAdapter,
} from "@trafficflow/core/mail";
import { dialect } from "@trafficflow/db/dialect";
import { bridgeTx, assertPassWalk, rosterAccountDb, passContext, type PassRoster, type BoundDb, type Db, type OpenPassSendAdapter, type UnboundDb } from "./context.js";

/**
 * The away responder's pass — reply-only, throttled per person, on all three hosts. It moved out
 * of the worker because the sync host's platform blocks outbound SMTP at the port level, so the
 * worker pass had almost certainly never delivered a reply. It now runs where a send can happen:
 * the API host on Cloud, the drain on a standalone desktop, the self-host send clock. Safety: an
 * away reply is a DETERMINISTIC standing order — exact text, written in advance, to a stated
 * audience, at a stated rate; the pass composes nothing. WHO is `awayEligibility` in core (pure,
 * table-testable); HOW OFTEN is the atomic upsert below. Reply-only: `Re: <what they wrote>` with
 * `In-Reply-To`/`References`, via `replySubject`.
 */

/**
 * Replies one INVOCATION may send, across every account it serves. Five — a cap on OUTBOUND MAIL
 * rather than database work: it bounds what a misconfiguration can do before anybody notices,
 * sized for the host with the least room (the hosted route runs in a serverless invocation with a
 * 60-second ceiling, and each reply is an SMTP dial plus an IMAP append, seconds each, unbounded
 * in the tail). A genuine away period answers a handful of people per minute; an account hitting
 * this ceiling every cycle is a fact worth reading in the log, not a throughput problem to tune
 * away.
 */
export const AWAY_SENDS_PER_RUN = 5;

/** Candidate rows examined per account per run. The send budget above is the real limit. */
export const AWAY_BATCH = 200;

/**
 * Candidate BOUNCES examined per account per run — see {@link markUndeliverableFromBounces}.
 *
 * Small on purpose. A bounce arrives within minutes of a failed delivery, the pass runs on a
 * clock, and one correspondent needs marking exactly once — so this is a runaway brake rather
 * than a page size, and a responder that somehow accumulated more than this many unmatched
 * bounces has a problem no page size fixes.
 */
export const AWAY_BOUNCE_SCAN = 50;

/**
 * How far back a bounce is believed to be about a reply this pass sent.
 *
 * Seven days. A delivery report normally arrives in seconds and at worst after an MTA's retry
 * schedule gives up, which is four to five days on the common defaults. The window exists so the
 * scan stays indexed and bounded rather than walking an account's whole history every tick; it is
 * not a correctness bound, because a bounce older than this tells us about a trip that has ended.
 */
export const AWAY_BOUNCE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Accounts one invocation will consult. A responder that is live right now is rare, so this is a
 * runaway brake rather than a page size — and it is bounded for the same reason the scheduled
 * pass bounds its own walk: one invocation must finish inside a platform deadline.
 */
export const AWAY_ACCOUNTS_PER_RUN = 50;

/** The throttle members — core's closed set, shared with the service validator and the import. */
export { AWAY_THROTTLES, type AwayThrottle } from "@trafficflow/core/mail";
import type { AwayThrottle } from "@trafficflow/core/mail";

/**
 * THE DIAL'S OWN DEADLINE — one budget entered at the top of a send and covering both of its
 * segments (the SMTP transaction and the Sent append), because a ceiling composed per segment is
 * no ceiling: each transport deadline bounds INACTIVITY, and a server answering one byte at a
 * time breaches none of them. Thirty seconds sits ABOVE the 25 s socket deadline either segment
 * may legitimately spend once, so the transport's own honest error still arrives first and this
 * is the backstop, and below the 60 s serverless ceiling. It is what makes the erasure window
 * between the reservation and the dial a duration somebody can look up.
 */
export const AWAY_DIAL_MS = 30_000;

/**
 * How many ids a reply's `References` may carry. Twenty is past what any client renders and well
 * short of anything a server refuses; the root is always kept, so a longer thread loses its middle
 * rather than its identity.
 */
export const AWAY_REFERENCES_MAX = 20;

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

const defaultLog = createLogger({ service: "away-responder" });

export interface AwayResponderPassDeps {
  roster?: PassRoster;
  /**
   * Stop before the next delivery — a predicate this pass consults between rows. A pass that has
   * begun is not entitled to finish: on the desktop the mailbox can change hands MID-PASS (the
   * socket dies, a re-dial re-reads the organizer lease, a stranger's claim is found) while this
   * loop still holds rows claimed under the old answer — sending them duplicates the real
   * organizer's reply from an install the mailbox no longer belongs to, and no check BEFORE the
   * pass can see it. `true` stops the loop where it stands; claimed rows are left to the
   * reconciler, the same recovery any crash takes. Absent means "never cancel", so every hosted
   * caller is unchanged.
   */
  cancelled?: () => boolean;

  /** The send transport — `makeSendAdapter` on the hosted and self-hosted hosts, the local dial on the desktop. */
  openSendAdapter: OpenPassSendAdapter;
  /**
   * HAS THIS INSTALL BEEN TOLD IT STILL HOLDS THIS MAILBOX? — asked twice per candidate: before
   * the reservation, and again at the send boundary, after the fence re-read and before the dial.
   * `false` leaves the candidate WHOLE either way: no ledger row, no spent throttle, the reply
   * still owed — at the boundary by releasing the reservation just taken. `cancelled` is the
   * cheap latch between rows; this is the re-read. Only the desktop and phone engine inject it.
   * The hosted route and the self-host clock pass none, and absent resolves to "yes" there.
   */
  stillOrganizing?: (mailboxId: string) => Promise<boolean>;
  /**
   * May this account's automation still fire? — the suspension gate, INJECTED: the fact lives in
   * the cloud half (`account_suspensions`) and this pass ships in the desktop engine bundle,
   * which may not name a cloud table. The hosted route and self-host clock inject the real read;
   * the standalone door injects nothing, which resolves to ELIGIBLE. Consulted BEFORE the
   * candidates are read, so a suspended account's mail is not examined and no ledger row is
   * written: replies go out promptly once the suspension lifts. Not inside a claim transaction —
   * the claim here is per-reply — but the signature matches the scheduled pass's, so one injector
   * serves both.
   */
  accountEligible?: (accountId: string, db: Db) => Promise<boolean>;
  /**
   * Which mailboxes this pass may answer for — absent means ALL, the hosted clock's shape. The
   * organizer JOIN already refuses a mailbox this install merely reads; this exists for the
   * standalone desktop: the drain calls the pass once PER RUNTIME, and without narrowing each
   * organizing runtime would scan and claim for every other one. AN EMPTY ARRAY MEANS NONE, not
   * absent: `undefined` is "no filter"; `[]` is "this caller has no mailboxes", which must answer
   * NOTHING. Folding them would make an install with no organizing runtime answer mail for every
   * mailbox in the store.
   */
  mailboxIds?: readonly string[];
  log?: Logger;
  now?: () => Date;
  /** Test seams. */
  batch?: number;
  sendsPerRun?: number;
  /** Test seam. Default {@link AWAY_DIAL_MS}. */
  dialMs?: number;
}

export interface AwayResponderPassResult {
  /** Accounts with a live responder that this invocation looked at. */
  accounts: number;
  /** Candidates DECIDED — every one of them wrote a ledger row. A released reservation is not one. */
  examined: number;
  sent: number;
  /** SMTP threw; the claim is kept and no second copy is ever offered. */
  unverified: number;
  /** The per-sender reservation refused: answered recently enough. */
  throttled: number;
  /** An eligibility guard held. */
  suppressed: number;
  /**
   * ACCOUNTS the suspension gate parked. Nothing about them was read or decided.
   *
   * Two counters and not one, because the old single `deferred` mixed units: this arm counted
   * ACCOUNTS and the send-path arm counted CANDIDATES, so `deferred: 51` could be fifty-one
   * messages, or one suspended account plus fifty messages, and an operator had no way to tell.
   */
  deferredAccounts: number;
  /**
   * CANDIDATES left for the next run without a ledger row, because their mailbox had no send path
   * or its mail server took no connection.
   * Nothing is decided and no reservation is spent.
   */
  deferredCandidates: number;
  /**
   * True ⇒ THE PASS STOPPED WITH MORE TO ANSWER. Three things set it and the sentence used to
   * name one: the send budget, the caller's `cancelled`, and a mailbox this install was told it
   * no longer holds. All three mean the same thing to a reader — come back next run.
   */
  capped: boolean;
  /**
   * CORRESPONDENTS newly marked unreachable this run, because a bounce for an earlier reply came
   * back. Counted separately from every other number here: it is not a decision about a candidate
   * and it spends no budget — it is what this run LEARNED, and a non-zero value is the operator's
   * signal that a responder has been writing to a dead address.
   */
  undeliverableMarked: number;
  /**
   * RESPONDERS THIS RUN SWITCHED OFF because their chosen end date had passed — see
   * {@link expireEndedResponders}. Its own counter and not folded into `accounts`: those are
   * responders that were LIVE, and this one is the number that just stopped being.
   */
  expired: number;
  /**
   * CANDIDATES the erasure fence refused — the account was erased after the candidate was read.
   *
   * Its own counter and not folded into `suppressed` or `throttled`, on this interface's standing
   * rule: those two say a rule about MAIL held, and this one says the account the mail belonged to
   * no longer exists. It is also the only counter here with no ledger row behind it — every table
   * this pass writes is one Art. 17 erasure empties, so recording the refusal in the database
   * would recreate exactly what the refusal exists to prevent. A non-zero value is not an error:
   * it is an erasure that landed while a pass was in flight, working as designed.
   */
  refusedErased: number;
  /**
   * CANDIDATES LEFT WHOLE because this install no longer holds their mailbox — nothing written,
   * nothing spent, nothing sent. A refusal at the send boundary counts here too: its reservation
   * is released, so it ends in the same state as one refused before the reservation.
   *
   * Its own counter for the reason every counter here has one: `deferredCandidates` says a
   * mailbox had no path to send BY, and this says this install had no standing to send AT ALL.
   * They end in the same state on purpose — the candidate is offered again — and an operator
   * reading one as the other would read a handover as a broken submission server.
   */
  refusedNotOrganizer: number;
}

/** One live responder, as the probe reads it. */
interface LiveResponder {
  accountId: string;
  body: string;
  audience: AwayAudience;
  throttle: AwayThrottle;
  /**
   * WHICH PILES THIS RESPONDER ANSWERS — the stored `text[]`, passed through to the one decision
   * site. `readonly string[]` and not `AwayPile[]`: it comes off a column, so a member this build
   * does not know is representable, and `awayEligibility` refuses it. Narrowing here would move
   * that refusal into a cast.
   */
  piles: readonly string[];
  /** max(enabled_at, starts_at) — the candidate floor. Never null: the probe requires enabled_at. */
  floor: Date;
}

/** One candidate, as the query hands it over. */
interface Candidate {
  id: string;
  mailboxId: string;
  fromAddress: string | null;
  subject: string;
  messageIdHeader: string | null;
  inReplyToChain: string | null;
  noForward: boolean;
  sensitivityCategory: string | null;
  headers: Record<string, unknown> | null;
  desiredFolder: string | null;
  alreadyReplied: boolean;
  /**
   * HAS A BOUNCE FOR AN EARLIER AWAY REPLY TO THIS SENDER COME BACK? — read in the candidate
   * query and handed to `awayEligibility` as a decided boolean, exactly like `alreadyReplied` and
   * for the same reason: the eligibility rule may not reach a database.
   */
  senderUndeliverable: boolean;
  ownAddress: string;
}

/**
 * ONE BOUNDED PASS. Never throws for a per-row or per-account fault — one broken responder must not
 * stop the rest, and the caller's own catch is for the probe alone.
 */
export async function runAwayResponderPass(
  walk: UnboundDb, deps: AwayResponderPassDeps,
): Promise<AwayResponderPassResult> {
  assertPassWalk(walk);
  const log = deps.log ?? defaultLog;
  const now = deps.now ?? ((): Date => new Date());
  const batch = deps.batch ?? AWAY_BATCH;
  const budget = deps.sendsPerRun ?? AWAY_SENDS_PER_RUN;
  const result: AwayResponderPassResult = {
    accounts: 0, examined: 0, sent: 0, unverified: 0, throttled: 0, suppressed: 0,
    deferredAccounts: 0, deferredCandidates: 0, capped: false, undeliverableMarked: 0,
    expired: 0, refusedErased: 0, refusedNotOrganizer: 0,
  };

  /* NONE MEANS NONE, decided before a single row is read. See the field's own note. */
  if (deps.mailboxIds !== undefined && deps.mailboxIds.length === 0) return result;

  /* Both before the probe. The ORDER between these two is not load-bearing and was measured not to
     be: the sweep's WHERE does not read `enabled_at` and it clears the column anyway, so a heal
     that ran first leaves the same row. Expiry is first because it saves the heal that write. */
  const live: LiveResponder[] = [];
  if (deps.roster) {
    for (const { accountId, id } of await deps.roster(AWAY_ACCOUNTS_PER_RUN)) {
      const scoped = rosterAccountDb(walk, { accountId });
      result.expired += await expireEndedResponders(scoped, now(), deps.mailboxIds, log, id);
      await healMissingEnabledAt(scoped, now(), id);
      live.push(...await liveResponders(scoped, now(), deps.mailboxIds, id));
    }
  } else {
    result.expired = await expireEndedResponders(walk, now(), deps.mailboxIds, log);
    await healMissingEnabledAt(walk, now());
    live.push(...await liveResponders(walk, now(), deps.mailboxIds));
  }
  /* THE ROTATION'S OTHER HALF — the accounts this invocation actually ENTERED, stamped once after
     the walk so the next tick starts behind them. Entered and not selected: the send budget can
     stop the walk on account five of fifty, and stamping the whole page would hand this defect
     straight to the budget — the forty-five it never reached would sort last and never be
     reached again. */
  const walked: string[] = [];

  for (const responder of live) {
    if (result.sent >= budget) { result.capped = true; break; }
    /* AND THE CALLER'S OWN STOP — see `cancelled`. An away reply is a promise made on the
       mailbox's behalf, so an install that has just discovered the mailbox is not its own must
       not keep making them. */
    if (deps.cancelled?.()) { result.capped = true; break; }
    /* COUNTED HERE AND NOT FROM `live.length`, because the budget can break this loop on account
       one of thirty: reporting the PROBE's size would tell an operator judging fleet coverage that
       thirty accounts were served when twenty-nine were never read. `capped: true` beside it is
       what says the rest are waiting. */
    result.accounts += 1;
    walked.push(responder.accountId);
    try {
      await answerForAccount(passContext(walk, responder.accountId, { userId: null, now, requestId: `away:${responder.accountId}` }).db, deps, responder, result, budget, batch, now, log);
    } catch (err) {
      // Per-account containment. A responder whose candidate read threw leaves NO ledger rows, so
      // the next run re-examines exactly the same window — nothing is spent and nobody is silenced.
      log.error("away_responder_account_failed", {
        accountId: responder.accountId, err,
        reason: "no reply was sent for this account and no candidate was decided; the next run " +
          "re-reads the same window and the ledger excludes only what was actually decided",
      });
    }
  }
  if (deps.roster) {
    for (const accountId of walked) await markConsidered(rosterAccountDb(walk, { accountId }), [accountId], now());
  } else {
    await markConsidered(walk, walked, now());
  }
  return result;
}

/**
 * The probe — every responder that is LIVE right now, one indexed read. `enabled_at IS NOT NULL`
 * is required: treating NULL as "the beginning of time" would answer the entire stored backlog. A
 * writer CAN produce that shape — during a rolling deploy an older API saves `enabled: true`
 * without writing `enabled_at`, and the probe would exclude the row FOR EVER: a responder
 * silently dead. So {@link healMissingEnabledAt} stamps `now()` on exactly that shape first — the
 * healing run answers no backlog. Nothing is composed here: a responder with no body is
 * unfinished, not defaulted — inventing text would put words nobody wrote into mail sent in their
 * name.
 */
/**
 * Stamp an enablement instant on a row that is enabled without one — the rolling-deploy shape
 * described on {@link liveResponders}: an older API enables a responder without writing
 * `enabled_at`, and the probe would exclude the row for ever. One guarded UPDATE per run,
 * matching nothing on a healthy deployment. `now` rather than `updated_at`: a row healed here
 * answers NO backlog, because its floor is the instant of the heal — the same direction every
 * absent-evidence decision in this feature takes: an unanswered correspondent is recoverable, a
 * stranger answered from a window nobody chose is not.
 */
/**
 * Switch off every responder whose end date has passed — one guarded UPDATE per run, matching
 * nothing once run. `ends_at` already ends the answering window, so this changes no mail; it
 * changes the STATE somebody reads and what a re-enable does: without it the switch says "On"
 * while nothing is sent, and extending the date months later would answer everything in between
 * (`enabled_at` only moves on OFF → ON). The write is `put`'s own switch-off: `enabled` false,
 * `enabled_at` null, `ends_at` cleared. Idempotent by the WHERE; narrowed by the caller's
 * mailboxes exactly as the probe is.
 */
async function expireEndedResponders(
  db: Db, at: Date, mailboxIds: readonly string[] | undefined, log: Logger, id?: string,
): Promise<number> {
  const rows = await bridgeTx(db).update(awayResponders)
    .set({ enabled: false, enabledAt: null, endsAt: null, updatedAt: at })
    .where(and(
      eq(awayResponders.enabled, true),
      id === undefined ? undefined : eq(awayResponders.id, id),
      isNotNull(awayResponders.endsAt),
      sql`${awayResponders.endsAt} < ${dialect(db).ts(at)}`,
      ...(mailboxIds === undefined ? [] : [exists(
        bridgeTx(db).select({ one: sql`1` }).from(mailboxes).where(and(
          eq(mailboxes.accountId, awayResponders.accountId),
          inArray(mailboxes.id, [...mailboxIds]),
        )),
      )]),
    ))
    .returning({ accountId: awayResponders.accountId });
  for (const row of rows) {
    log.info("away_responder_expired", {
      accountId: row.accountId,
      reason: "the end date this responder was given has passed; it is switched off and the date " +
        "cleared, so nothing further is sent until somebody turns it on again",
    });
  }
  return rows.length;
}

async function healMissingEnabledAt(db: Db, at: Date, id?: string): Promise<void> {
  await bridgeTx(db).update(awayResponders)
    .set({ enabledAt: at })
    .where(and(eq(awayResponders.enabled, true), isNull(awayResponders.enabledAt), id === undefined ? undefined : eq(awayResponders.id, id)));
}

/**
 * Stamp the rotation column on the responders this invocation WALKED — one UPDATE, after the walk.
 *
 * NOT `updated_at`: that column is the away EPISODE key (`away_responder_sent.responder_updated_at`),
 * and moving it once a minute would open a new episode each tick and re-answer every correspondent.
 * An UPDATE and never an insert, so an account erased between the probe and here matches zero rows
 * and nothing the Art. 17 sweep took can be recreated from it. Left to throw rather than swallowed:
 * a store that cannot take this write is not the per-account fault the loop above contains, and a
 * tick that dies here is safe to repeat — the ledger is what makes a reply at-most-once, not this.
 */
async function markConsidered(db: Db, walked: readonly string[], at: Date): Promise<void> {
  if (walked.length === 0) return;
  // One liveResponders page, or a single account on the roster path.
  if (walked.length > AWAY_ACCOUNTS_PER_RUN) throw new RangeError("Away rotation exceeds one page");
  const tx = bridgeTx(db);
  const accountIds = new Set(walked);
  const pending = () => inArray(awayResponders.accountId, [...accountIds]);
  const changed = await tx.update(awayResponders)
    .set({ lastConsideredAt: at })
    .where(pending()).returning({ id: awayResponders.accountId });
  for (const row of changed) accountIds.delete(row.id);
  if (accountIds.size) {
    // An erasure during the walk legitimately removes the responder.
    const remaining = await tx.select({ id: awayResponders.accountId }).from(awayResponders)
      .where(pending());
    checkBackgroundWrite("away_rotation", changed, changed.length + remaining.length);
  }
}

async function liveResponders(
  db: Db, at: Date, mailboxIds: readonly string[] | undefined, id?: string,
): Promise<LiveResponder[]> {
  const d = dialect(db);
  const rows = await bridgeTx(db).select({
    accountId: awayResponders.accountId,
    body: awayResponders.body,
    audience: awayResponders.audience,
    throttle: awayResponders.throttle,
    piles: awayResponders.piles,
    startsAt: awayResponders.startsAt,
    enabledAt: awayResponders.enabledAt,
  }).from(awayResponders)
    .where(and(
      eq(awayResponders.enabled, true),
      id === undefined ? undefined : eq(awayResponders.id, id),
      isNotNull(awayResponders.enabledAt),
      // IN-WINDOW, inclusive at both ends. An absent bound is OPEN at that end — what the column
      // means and what the API accepts — and never "now": reading an absent `startsAt` as the
      // current instant would make an enabled responder with no dates answer nobody.
      // THROUGH THE SEAM'S TIMESTAMP BINDER. Written as an explicit server cast, this pass failed
      // on the device store at `unrecognized token: ":"` — and it is the pass every drain runs, so
      // it took the drain down rather than the responder. The binder writes each store's own
      // literal for one instant: the server's cast, unchanged, and this store's epoch millisecond.
      or(isNull(awayResponders.startsAt), sql`${awayResponders.startsAt} <= ${d.ts(at)}`)!,
      or(isNull(awayResponders.endsAt), sql`${awayResponders.endsAt} >= ${d.ts(at)}`)!,
      /**
       * The mailbox narrowing reaches the PROBE, not only the candidates. It used to be discarded
       * here (`void mailboxIds`). Cheaply wrong: a caller naming its mailboxes still read up to
       * `AWAY_ACCOUNTS_PER_RUN` responders for accounts it did not ask about and ran a full
       * candidate query for each. And correctly wrong: the probe is a PAGE — ordered and capped,
       * it can exclude the very account the caller named (the shared test store shows it today:
       * 70 live responders older than a freshly seeded one, cap 50), so a drain naming its own
       * mailbox would be silently served nothing. The page is now drawn from the accounts owning
       * the named mailboxes; absent means every account, the hosted clock's shape.
       */
      ...(mailboxIds === undefined ? [] : [exists(
        bridgeTx(db).select({ one: sql`1` }).from(mailboxes).where(and(
          eq(mailboxes.accountId, awayResponders.accountId),
          inArray(mailboxes.id, [...mailboxIds]),
        )),
      )]),
    ))
    /* THE ROTATION, and it is what makes the cap a bound on HOW MUCH work happens rather than on
       WHOSE. Ordered by `enabled_at` alone the page was deterministic and therefore the SAME
       fifty every tick: past fifty live responders the ones behind the page were shown as enabled
       and answered nobody, for as long as the page ahead of them stayed on. `last_considered_at`
       leads the order, so the accounts a run walked sort last and the ones behind them come up
       next; `enabled_at` stays as the tie-break, which is the old rule inside one rotation — the
       responder waiting longest first, and a scan-dependent order still refused. The cap is
       unchanged: every enabled responder is reached within ceil(N / AWAY_ACCOUNTS_PER_RUN) ticks.
       The column is NOT NULL on both stores because the two order NULLs in opposite directions. */
    .orderBy(
      asc(awayResponders.lastConsideredAt),
      asc(awayResponders.enabledAt),
      asc(awayResponders.accountId),
    )
    .limit(AWAY_ACCOUNTS_PER_RUN);

  const out: LiveResponder[] = [];
  for (const r of rows) {
    const body = (r.body ?? "").trim();
    if (body.length === 0) continue;            // unconfigured — see the header
    const enabledAt = r.enabledAt;
    if (!enabledAt) continue;                   // narrowed for the type; the WHERE already refused it
    // THE FLOOR: the LATER of "when this was turned on" and "when the away period begins". Both
    // halves are needed — `enabled_at` alone answers mail that arrived between a scheduled start
    // being saved and that start arriving; `starts_at` alone (or its absence) answers the entire
    // stored backlog the moment somebody enables a responder with no dates.
    const floor = r.startsAt && r.startsAt.getTime() > enabledAt.getTime() ? r.startsAt : enabledAt;
    out.push({
      accountId: r.accountId,
      body,
      audience: r.audience as AwayAudience,
      throttle: r.throttle as AwayThrottle,
      /* NOT defaulted to the answerable set on an absent value. The column is NOT NULL with a
         DEFAULT of `{INBOX}`, so `null` here can only mean a driver handed back something
         unexpected — and reading that as "answer everything" is the absent-evidence-selects-the
         -sending-branch mistake this file refuses everywhere else. An empty array answers nobody. */
      piles: r.piles ?? [],
      floor,
    });
  }
  return out;
}

/** One account: gate, read, group by mailbox, answer. */
async function answerForAccount(
  db: BoundDb, deps: AwayResponderPassDeps, responder: LiveResponder,
  result: AwayResponderPassResult, budget: number, batch: number,
  now: () => Date, log: Logger, passedOver: ReadonlySet<string> = new Set(),
): Promise<void> {
  // THE SUSPENSION GATE, before anything is read or decided. A parked account's mail is not
  // examined at all, so nothing is recorded as suppressed and the replies go out promptly once the
  // suspension lifts — see the field's note.
  if (deps.accountEligible && !(await deps.accountEligible(responder.accountId, db))) {
    result.deferredAccounts += 1;
    return;
  }

  /* ── WHAT CAME BACK, BEFORE ANYTHING GOES OUT ────────────────────────────────────────────
   *
   * Read for THIS account and BEFORE its candidates, so a correspondent whose address bounced is
   * already unreachable when this run decides about their next message rather than one run later.
   * Ordering it after the read would cost exactly one more reply and one more bounce per
   * correspondent, which is the loop being fixed. */
  result.undeliverableMarked += await markUndeliverableFromBounces(
    db, responder.accountId, now(), log,
  );

  // Every address on this account, INCLUDING disabled and errored mailboxes: an address that was
  // ours is still ours, and a responder that answers a former mailbox of its own owner is the same
  // loop as one that answers its current one.
  const ownRows = await bridgeTx(db)
    .select({ address: mailboxes.address }).from(mailboxes)
    .where(eq(mailboxes.accountId, responder.accountId));
  const ownAddresses = new Set(ownRows.map((m) => awayNormalizeAddress(m.address)));

  const candidates = await readCandidates(db, responder, deps.mailboxIds, batch, passedOver);
  if (candidates.length === 0) return;

  const textHash = awayTextHash(responder.body);

  // Eligibility FIRST, the adapter only for what survives it. The order was reversed and wrong:
  // `awayEligibility` needs no network, but it was reached only inside the `try` following a
  // successful `openSendAdapter` — so a mailbox whose factory throws (no credentials,
  // disconnected, a standalone install with no submission server) left ALL its candidates
  // deferred with no ledger row. That is starvation, not waste: `readCandidates` is oldest-first
  // with a fixed limit and the ledger anti-join is the only thing that removes a row, so
  // undecidable candidates pin the oldest page of every later run — once there are `batch` of
  // them, nothing behind them on the account is examined again, including a healthy mailbox's
  // candidates. So: decide every candidate first (a suppression writes its ledger row and leaves
  // the set permanently), open a transport LAZILY, only when a candidate survives to needing one.
  const byMailbox = new Map<string, Candidate[]>();
  for (const c of candidates) {
    const held = byMailbox.get(c.mailboxId);
    if (held) held.push(c); else byMailbox.set(c.mailboxId, [c]);
  }

  const stopped = new Set(passedOver);
  for (const [mailboxId, group] of byMailbox) {
    if (result.sent >= budget) { result.capped = true; return; }
    /* ── THE CALLER'S STOP, PER MAILBOX ─────────────────────────────────────────────────────
     *
     * The check at the top of `runAwayResponderPass` sees the pass ONCE, and the desktop hands
     * this pass a single account — so on the door that needs it most, that outer check fires
     * before any work and never again. Everything that could go wrong during a pass therefore
     * went unseen: the socket dies, a re-dial re-reads the lease, a stranger's claim is found,
     * and this loop is still holding candidates it selected under the old answer. */
    if (deps.cancelled?.()) { result.capped = true; return; }

    /* THE TRANSPORT, OPENED AT MOST ONCE PER MAILBOX AND ONLY ON DEMAND. `null` once a factory has
       thrown, so a broken mailbox costs ONE failed dial per run rather than one per candidate. */
    /* A one-field box rather than a bare `let`: the handle is assigned inside a closure and read
       in `finally`, and TypeScript narrows a closure-assigned `let` to `never` at the read. */
    const held: { adapter: SendAdapter | null } = { adapter: null };
    let openFailed = false;
    const transport = async (): Promise<SendAdapter | null> => {
      if (held.adapter || openFailed) return held.adapter;
      try {
        held.adapter = await deps.openSendAdapter(mailboxId, db);
      } catch (err) {
        openFailed = true;
        log.warn("away_responder_no_send_path", {
          accountId: responder.accountId, mailboxId, err,
          reason: "no reservation was spent and no correspondent was recorded as answered — the " +
            "candidates that needed a send are examined again next run; the ones an eligibility " +
            "guard refused were decided anyway, so they cannot pin the page",
        });
      }
      return held.adapter;
    };

    try {
      for (const candidate of group) {
        if (result.sent >= budget) { result.capped = true; return; }
        /* AND PER CANDIDATE, which is the one that actually bounds the damage. A mailbox's group
           can hold many correspondents, and each `answerOne` is a DELIVERY: without this, a
           hand-over discovered after the first reply still let the rest of the group go out in
           the user's name from an install that no longer organizes the mailbox. Beside the
           budget check because it answers the same question — may this pass send one more? */
        if (deps.cancelled?.()) { result.capped = true; return; }
        const verdict = await answerOne(
          db, deps, responder, candidate, ownAddresses, textHash, transport, result, now, log,
        );
        // `break`, never `return`: the refusal is about THIS mailbox. The `finally` below closes
        // the transport and the next group is walked, which is what an account holding one
        // mailbox somebody else took and one it still holds needs.
        // A changed responder belongs to the whole account. Leave its other mail for the next pass.
        if (verdict === "changed") return;
        if (verdict === "stop") { result.capped = true; stopped.add(mailboxId); break; }
      }
      if (openFailed) stopped.add(mailboxId);
    } finally {
      // ALWAYS, including the send-budget return above: a leaked authenticated socket on the send
      // path is worse than elsewhere, because what follows it is a retry of a send. `adapter` is
      // null when nothing on this mailbox ever needed a transport, which is the common case for a
      // page of mailing-list mail.
      if (held.adapter) {
        await held.adapter.close().catch(() => { /* already broken; nothing to act on */ });
      }
    }
  }
  /* A MAILBOX THAT CANNOT SEND NOW HOLDS UP NO OTHER: its letters stay owed and are the oldest of every run, so a full
     page of them hid whatever stood behind. Read on without it; each turn passes over one mailbox more. */
  if (candidates.length === batch && stopped.size > passedOver.size) {
    await answerForAccount(db, deps, responder, result, budget, batch, now, log, stopped);
  }
}

/**
 * THE BACKSTOP, not the producer — which is what this claimed, and what 24 rows with zero stamps
 * in managed production measured. The tie is the MINTED Message-ID, and this scan looks for it in
 * `In-Reply-To`/`References`; RFC 3462 puts the failed headers in a `message/rfc822-headers` PART
 * reaching neither, so most mailers were invisible here. The producer is now the ingest path
 * (`pipeline.ts` → `RepoPort.markAwayReplyUndeliverable`); this stays for reports that DO set the
 * threading headers, and both writers pass the same `IS NULL`. The address marked is the LEDGER
 * row's `sender`, never the mailer-daemon, and the message must also BE a report — a human reply
 * carries the minted id too. A fault means this run does not learn: 0 on a throw. A report gone from
 * the server keeps no `Content-Type` (`gone-letter-headers.ts`), so it is read only while it is there.
 */
async function markUndeliverableFromBounces(
  db: Db, accountId: string, at: Date, log: Logger,
): Promise<number> {
  try {
    const since = new Date(at.getTime() - AWAY_BOUNCE_WINDOW_MS);
    /* The candidate bounces: a message on this account, inside the window, whose threading
       headers quote one of this account's own minted reply ids, for a correspondent not already
       marked. `->>` on a stored header renders an ARRAY value as its JSON text (`["<id>"]`), which
       a substring test reads correctly — the map is written array-valued by `mime.ts`. */
    const rows = await bridgeTx(db).select({
      sender: awayReplies.sender,
      headers: messageBodies.headers,
      minted: awayReplies.mintedMessageId,
    })
      .from(awayReplies)
      .innerJoin(messages, and(
        eq(messages.accountId, awayReplies.accountId),
        /* NOT the message the reply answered — that one is the parent, not a bounce. A `ne`
           against NULL is UNKNOWN and would drop the whole ledger row, so a reply whose parent
           was expunged (mail 0118 nulls the pointer) would stop being watched for bounces: with
           no parent there is nothing to exclude. */
        or(isNull(awayReplies.messageId), ne(messages.id, awayReplies.messageId)),
      ))
      .innerJoin(messageBodies, eq(messageBodies.messageId, messages.id))
      .where(and(
        eq(awayReplies.accountId, accountId),
        isNotNull(awayReplies.mintedMessageId),
        // Only a reply that actually went out can have bounced. A `throttled` or `suppressed` row
        // never dialled, and its minted id was cleared for exactly that reason.
        inArray(awayReplies.outcome, ["sent", "unverified"]),
        gt(messages.createdAt, since),
        // ALREADY MARKED CORRESPONDENTS ARE OUT, so a bounce that stays in the mailbox does not
        // re-stamp the same person on every tick — which would move `undeliverable_at` forward for
        // ever and make "when did we learn this" a lie.
        sql`NOT EXISTS (
          SELECT 1 FROM ${awaySenderState} AS ss
           WHERE ss.account_id = ${awayReplies.accountId}
             AND ss.sender = ${awayReplies.sender}
             AND ss.undeliverable_at IS NOT NULL
        )`,
        sql`(
             ${messageBodies.headers}->>'in-reply-to' LIKE '%' || ${awayReplies.mintedMessageId} || '%'
          OR ${messageBodies.headers}->>'references'  LIKE '%' || ${awayReplies.mintedMessageId} || '%'
        )`,
      ))
      .limit(AWAY_BOUNCE_SCAN);

    /* THE SHARED REPORT TEST. A matched id plus a human reply is a live correspondent; only a
       matched id plus a delivery report is a dead address. */
    const dead = new Set<string>();
    for (const r of rows) {
      if (isDeliveryReport((r.headers ?? {}) as Record<string, unknown>)) dead.add(r.sender);
    }
    if (dead.size === 0) return 0;

    /* One guarded UPDATE. `IS NULL` in the WHERE as well as in the read above, because two runners
       can reach this with the same row in hand — the first stamp is the one that stands, and the
       count returned is what THIS run actually changed. */
    const marked = await bridgeTx(db).update(awaySenderState)
      .set({ undeliverableAt: at })
      .where(and(
        eq(awaySenderState.accountId, accountId),
        inArray(awaySenderState.sender, [...dead]),
        isNull(awaySenderState.undeliverableAt),
      ))
      .returning({ sender: awaySenderState.sender });

    if (marked.length > 0) {
      // NO ADDRESS IN THE LOG. The count and the account, which is what an operator can act on.
      log.info("away_sender_undeliverable", {
        accountId, marked: marked.length,
        reason: "a delivery report came back for an away reply sent to these correspondents; no " +
          "further automatic reply is sent to them, which is what stops one bounce per throttle " +
          "interval arriving in this mailbox for the rest of the away period",
      });
    }
    return marked.length;
  } catch (err) {
    log.warn("away_bounce_scan_failed", {
      accountId, err,
      reason: "this run did not learn which correspondents are unreachable; nothing was decided " +
        "and no reply was withheld — the next run reads the same bounces",
    });
    return 0;
  }
}

/**
 * The candidate query — every predicate is CANDIDACY, never a suppression (a guard in the WHERE
 * cannot be watched to fail; what DECIDES lives in `awayEligibility`). A row held in the loop
 * writes no ledger row, pins the oldest page, and the pass stops converging. floor: `created_at >
 * floor AND date >= floor` — the ingest clock lies about history (a backfill stamps years-old
 * mail with the ingest instant), so the message's own send time is required; NULL `date` is out.
 * placement: `last_set_by <> 'external'` — an external placement is not an arrival. ledger: the
 * anti-join — a decided candidate leaves the set permanently. organizer:
 * `organizer_role='organizer' AND status='connected'` — a READER never replies.
 */
async function readCandidates(
  db: Db, responder: LiveResponder, mailboxIds: readonly string[] | undefined, batch: number,
  passedOver: ReadonlySet<string>,
): Promise<Candidate[]> {
  const rows = await bridgeTx(db).select({
    id: messages.id,
    mailboxId: messages.mailboxId,
    fromAddress: messages.fromAddress,
    subject: messages.subject,
    messageIdHeader: messages.messageIdHeader,
    noForward: messages.noForward,
    sensitivityCategory: messages.sensitivityCategory,
    headers: messageBodies.headers,
    desiredFolder: folderState.desiredFolder,
    ownAddress: mailboxes.address,
    /**
     * Is this correspondent's address dead? — one correlated EXISTS over the sender state,
     * decided in SQL. A LEFT JOIN would be the obvious and wrong shape: that table is also the
     * THROTTLE's row, so the join would put a column here whose absence (a sender never answered)
     * is indistinguishable from a present row with a null stamp. An EXISTS answers the one
     * question asked, and a sender with no row is correctly `false`. Matched on the NORMALISED
     * address, because that is what the reservation writes: `lower(trim(…))` on both sides, or a
     * correspondent who wrote from two spellings of one address is two people.
     */
    senderUndeliverable: sql<boolean>`EXISTS (
      SELECT 1 FROM ${awaySenderState} AS ss
       WHERE ss.account_id = ${messages.accountId}
         AND ss.sender = lower(trim(${messages.fromAddress}))
         AND ss.undeliverable_at IS NOT NULL
    )`.as("sender_undeliverable"),
    /**
     * Has this correspondent already heard from this mailbox about this thread? — one correlated
     * EXISTS, handed to `awayEligibility` as a boolean. "Own-authored" is `from_address` being
     * one of the account's own addresses — the only durable record of authorship: ingest sees the
     * Sent copy of everything, so a manual reply and an earlier automatic reply from ANY install
     * both land as an own-authored message in the thread. `date >= candidate.date` scopes it to a
     * reply TO this message. It covers what the ledger cannot: the ledger is per-install, so an
     * install that took over mid-window has no row for a reply another install sent — but that
     * reply is in the mailbox, and this sees it.
     */
    alreadyReplied: sql<boolean>`EXISTS (
      SELECT 1 FROM ${messages} AS m2
       WHERE m2.account_id = ${messages.accountId}
         AND m2.thread_id IS NOT NULL
         AND m2.thread_id = ${messages.threadId}
         AND m2.id <> ${messages.id}
         AND m2.date >= ${messages.date}
         AND lower(m2.from_address) IN (
           SELECT lower(mb2.address) FROM ${mailboxes} AS mb2
            WHERE mb2.account_id = ${messages.accountId})
    )`.as("already_replied"),
  })
    .from(messages)
    .innerJoin(mailboxes, eq(mailboxes.id, messages.mailboxId))
    /**
     * An INNER join — a suppression-set hole if it is not. It was a LEFT join with `headers ??
     * {}` downstream: `{}` reads as "no markers", the PERMISSIVE answer, so a message with no
     * stored body cleared `List-Id`, `List-Unsubscribe`, `Feedback-ID`, `Precedence` and the rest
     * in one go and fell through to "send". Body-less rows are real: the desktop's Cloud mirror
     * inserts `messages` without bodies and backfills them. The concrete failure is an auto-reply
     * to a mailing list, or to another responder — an unbounded loop. A message whose body has
     * not arrived is NOT A CANDIDATE YET: it costs a poll interval and fails toward silence.
     */
    .innerJoin(messageBodies, eq(messageBodies.messageId, messages.id))
    .leftJoin(folderState, eq(folderState.messageId, messages.id))
    .leftJoin(awayReplies, and(
      eq(awayReplies.accountId, messages.accountId), eq(awayReplies.messageId, messages.id),
    ))
    .where(and(
      eq(messages.accountId, responder.accountId),
      // NOT DELETED: a gone letter's header block is cut (`gone-letter-headers.ts`), list and bounce lines
      // included. Candidacy, not a decision: no ledger row, so a letter that comes back is judged whole.
      isNull(messages.deletedAt),
      gt(messages.createdAt, responder.floor),
      gte(messages.date, responder.floor),
      // `ne 'external'`, so `'us'` AND `'peer'` are both candidates — deliberately. This asks
      // "did mail arrive for me", not "may I move it": a message a READER adopted at the gate
      // (`'peer'`, `pipeline.ts#readerAdoption`) is still an arrival somebody sent, and the one
      // thing that must not earn an auto-reply is a message the user themselves filed.
      or(isNull(folderState.lastSetBy), ne(folderState.lastSetBy, "external")),
      // A DECIDED CANDIDATE IS OUT, FOR EVER. The anti-join, and the reason the pass converges.
      isNull(awayReplies.id),
      // THE ORGANIZER JOIN. A reader never replies — see the header.
      eq(mailboxes.organizerRole, "organizer"),
      eq(mailboxes.status, "connected"),
      ...(mailboxIds === undefined ? [] : [inArray(messages.mailboxId, [...mailboxIds])]),
      ...(passedOver.size === 0 ? [] : [notInArray(messages.mailboxId, [...passedOver])]),
      // A guard against a NULL date slipping through the comparison on a driver that folds it.
      isNotNull(messages.date),
    ))
    // Oldest first: if the budget clips this run, the people who wrote first are answered first.
    .orderBy(asc(messages.createdAt), asc(messages.id))
    .limit(batch);

  return rows.map((r) => ({
    id: r.id,
    mailboxId: r.mailboxId,
    fromAddress: r.fromAddress,
    subject: r.subject,
    messageIdHeader: r.messageIdHeader,
    /* The parent's own `References`, out of the stored header map — there is no column for it.
       Read case-blind over the object's OWN keys, for the reason `awayHeaderValues` states: a
       stored header map is `JSON.parse`d, so a bare `h["references"]` both misses `References` and
       can return an inherited value. */
    inReplyToChain: headerText((r.headers ?? {}) as Record<string, unknown>, "references"),
    noForward: r.noForward,
    sensitivityCategory: r.sensitivityCategory,
    headers: (r.headers ?? null) as Record<string, unknown> | null,
    desiredFolder: r.desiredFolder,
    alreadyReplied: Boolean(r.alreadyReplied),
    senderUndeliverable: Boolean(r.senderUndeliverable),
    ownAddress: r.ownAddress,
  }));
}

/**
 * The fence's two refusals, read as ONE outcome: the reply is not sent and nothing is written,
 * whether the account or the mailbox is the erased subject. `subjectOf` is what the log line says
 * it was — the counter is shared because the person's reading of both is the same.
 */
const isErasedRefusal = (err: unknown): boolean =>
  err instanceof AccountErasedError || err instanceof MailboxErasedError;
const subjectOf = (err: unknown): string =>
  err instanceof MailboxErasedError ? "mailbox" : "account";

/** The deadline breached — the send did not finish, and whether it was delivered is unknown. */
class AwayDialTimeout extends Error {
  constructor(readonly ms: number) {
    super(`the submission server did not finish this send within ${ms} ms`);
    this.name = "AwayDialTimeout";
  }
}

/**
 * ONE BUDGET OVER THE WHOLE SEND, entered at the top rather than composed per segment. A breach
 * is deliberately NOT a cancellation: the work keeps its own socket and the caller's `finally`
 * closes it, because what this bounds is how long a RESERVATION may sit unresolved, not how long
 * a server may be given to answer. `packages/api/src/send-adapter.ts` records that racing an
 * adapter operation teaches a caller who wants a VERDICT nothing; the verdict here is the
 * reservation's own ending, and that ending is `unverified` either way.
 */
async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new AwayDialTimeout(ms)), ms);
    })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Read the clock after the settings come back. A slow connection can outlast the away period. */
async function stillAway(db: Db, seen: LiveResponder, now: () => Date): Promise<boolean> {
  const [current] = await bridgeTx(db).select().from(awayResponders)
    .where(eq(awayResponders.accountId, seen.accountId)).limit(1);
  if (!current?.enabled || !current.enabledAt) return false;
  const at = now();
  const floor = Math.max(current.enabledAt.getTime(), current.startsAt?.getTime() ?? -Infinity);
  return floor === seen.floor.getTime() && floor <= at.getTime() && (!current.endsAt || at <= current.endsAt)
    && current.body?.trim() === seen.body && current.audience === seen.audience && current.throttle === seen.throttle
    && current.piles.length === seen.piles.length && current.piles.every((pile) => seen.piles.includes(pile));
}

async function beforeSubmission(
  db: Db, deps: AwayResponderPassDeps, responder: LiveResponder, candidate: Candidate, claim: AwayClaim,
  result: AwayResponderPassResult, now: () => Date, log: Logger,
): Promise<"go on" | "stop" | "changed" | null> {
  /* ── 3b. THE PRE-DIAL RE-READ, the fence itself and not half of it ───────────────────────
   * The reservation COMMITTED, and an erasure can still land between that commit and this dial;
   * a send is irreversible, so the fence is asked once more rather than trusted. THE SAME DOOR
   * the reservation asks, in its own transaction: this read used to be `readAccountErasedAt`
   * alone, and a MAILBOX erased in exactly this window was answered — its row survives its own
   * sweep as a tombstone, so the account's stamp says nothing about it. One transaction for both
   * arms keeps `fenceErased`'s lock order and reads the two rows as one answer. A refusal writes
   * nothing: the sweep has already taken the `pending` row this pass reserved.
   */
  try {
    await bridgeTx(db).transaction(async (tx) => {
      await fenceErased(tx, dialect(db), {
        accountId: responder.accountId, mailboxId: candidate.mailboxId,
      });
    });
  } catch (err) {
    if (!isErasedRefusal(err)) throw err;
    result.examined += 1;
    result.refusedErased += 1;
    log.warn("away_reply_refused_erased", {
      accountId: responder.accountId, mailboxId: candidate.mailboxId, messageId: candidate.id,
      reason: `the ${subjectOf(err)} was erased between the reservation and the dial; nothing ` +
        "was sent and the reserved row went with the sweep",
    });
    return "go on";
  }

  /* ── 3c. THE LEASE, ASKED AT THE SEND BOUNDARY, BY THE PASS ──────────────────────────────
   * Asked here and not inside the transport, because only the
   * pass can tell a refusal that dialled nothing from an SMTP throw that may have delivered
   * something: this one is certain, so the reservation is RELEASED rather than kept `unverified`,
   * and the reply stays owed — here, if the lease comes back, or on the install that holds it. */
  if (deps.stillOrganizing && !(await deps.stillOrganizing(candidate.mailboxId))) {
    await release(db, claim);
    result.refusedNotOrganizer += 1;
    log.info("away_reply_released_not_organizer", {
      accountId: responder.accountId, mailboxId: candidate.mailboxId, messageId: candidate.id,
      reason: "another install took this mailbox between the reservation and the dial, so " +
        "nothing was sent; the reservation was released and the reply is still owed; the " +
        "install that holds the mailbox answers it",
    });
    return "stop";
  }
  try {
    if (await stillAway(db, responder, now)) return null;
  } catch (err) {
    await release(db, claim);
    throw err;
  }
  await release(db, claim);
  return "changed";
}

/**
 * One candidate: decide, reserve, send, finalize — the order is the correctness argument. (1)
 * ELIGIBILITY, no network: a suppression writes its ledger row and stops. (2) THE RESERVATION,
 * one transaction committed BEFORE anything dials: the ledger INSERT (0 rows = another runner owns
 * it) and the sender upsert whose WHERE is the throttle (0 rows = finalized `throttled`). (3) THE
 * SEND, outside the transaction, after the lease is asked once more — a refusal there dialled
 * nothing, so it RELEASES the reservation. (4) THE FINALIZE, a compare-and-swap on the
 * reservation's own row id and `outcome='pending'`. Reserving BEFORE the send makes a crash cost
 * ONE UNSENT REPLY; after, a duplicate reply on every re-run — and at-most-once is the requirement.
 */
async function answerOne(
  db: Db, deps: AwayResponderPassDeps, responder: LiveResponder, candidate: Candidate,
  ownAddresses: ReadonlySet<string>,
  textHash: string, transport: () => Promise<SendAdapter | null>,
  result: AwayResponderPassResult, now: () => Date, log: Logger,
): Promise<"go on" | "stop" | "changed"> {
  const sender = awayNormalizeAddress(candidate.fromAddress);

  // ── 1. WHO. The whole suppression set, in one pure function. ─────────────────────────────
  const suppression = awayEligibility({
    fromAddress: candidate.fromAddress,
    headers: candidate.headers ?? {},
    desiredFolder: candidate.desiredFolder,
    sensitivityCategory: candidate.sensitivityCategory,
    noForward: candidate.noForward,
    alreadyReplied: candidate.alreadyReplied,
    senderUndeliverable: candidate.senderUndeliverable,
  }, responder.audience, ownAddresses, responder.piles);

  if (suppression !== null) {
    try {
      await recordDecision(db, responder, candidate, sender, "suppressed", suppression, textHash, now());
    } catch (err) {
      // Same fence, same ending as the reservation's: the ledger row carries this correspondent's
      // address and the sweep has taken the table, so the refusal is recorded in the counter and
      // the log rather than in a row that would put the address back.
      if (!isErasedRefusal(err)) throw err;
      result.refusedErased += 1;
      log.warn("away_reply_refused_erased", {
        accountId: responder.accountId, mailboxId: candidate.mailboxId, messageId: candidate.id,
        reason: `the ${subjectOf(err)} was erased before this suppressed candidate's ledger row ` +
          "was written; no row is recorded and nothing was sent",
      });
      return "go on";
    }
    result.examined += 1;
    result.suppressed += 1;
    return "go on";
  }

  // The transport, resolved BETWEEN the verdict and the reservation — both halves load-bearing:
  // after eligibility, so a mailbox that cannot dial still DECIDES the candidates a guard refuses
  // (they leave the set for good instead of pinning the oldest page); before the reservation, so
  // a candidate that needs a send but has no path costs NOTHING — no ledger row, no spent
  // throttle, nobody recorded as answered. It is `deferred` and the next run tries again, the
  // branch a standalone install with no submission server actually takes.
  const adapter = await transport();
  if (!adapter) {
    result.deferredCandidates += 1;
    return "go on";
  }

  /* ── 2b. THE LEASE, ASKED BEFORE THE RESERVATION IS SPENT ────────────────────────────────
   * An away reply is reserved only by an install that has been TOLD it holds the mailbox. Asked
   * after the transport — a candidate with no send path must not cost a lease read — and before
   * `reserve`, so the ordinary refusal writes nothing at all: no ledger row, and no throttle a
   * sibling runner could read in the moment before a release. The candidate stays offerable —
   * here, and on the install that now holds the mailbox. Step 3c asks again at the dial.
   */
  if (deps.stillOrganizing && !(await deps.stillOrganizing(candidate.mailboxId))) {
    result.refusedNotOrganizer += 1;
    log.info("away_reply_refused_not_organizer", {
      accountId: responder.accountId, mailboxId: candidate.mailboxId, messageId: candidate.id,
      reason: "another install holds this mailbox now, so no reservation was taken and nothing " +
        "was sent; this message is still unanswered and the install that holds the mailbox " +
        "answers it from its own pass",
    });
    /* AND THIS MAILBOX'S PAGE ENDS HERE. The answer is about the MAILBOX and not about this
       candidate, so asking again for the next row spends an IMAP round trip on an answer already
       given — and it is about THIS mailbox alone, so another mailbox on the same account is still
       walked. The caller's `cancelled` latch says the same thing from the other side and stays. */
    return "stop";
  }

  // ── 3. THE RESERVATION AND THE ATOMIC THROTTLE ───────────────────────────────────────────
  const at = now();
  const minted = mintMessageId(domainOf(candidate.ownAddress));
  let reservation: Awaited<ReturnType<typeof reserve>>;
  try {
    reservation = await reserve(db, responder, candidate, sender, textHash, minted, at);
  } catch (err) {
    /* THE ACCOUNT WAS ERASED WHILE THIS CANDIDATE WAS IN FLIGHT. The fence rolled the reservation
       back, so no ledger row and no sender-state row carrying this correspondent's address
       survives — which is the whole point: the sweep had already taken both, and a reservation
       committing behind it would have put them back. Nothing is recorded in the DATABASE here,
       deliberately: every table this pass writes is one erasure empties, so a row explaining the
       refusal would be the recreated row. The counter and this line are the record. */
    if (isErasedRefusal(err)) {
      result.refusedErased += 1;
      log.warn("away_reply_refused_erased", {
        accountId: responder.accountId, mailboxId: candidate.mailboxId, messageId: candidate.id,
        reason: `the ${subjectOf(err)} was erased after this candidate was read; no reply is ` +
          "sent and no row is written — the reservation rolled back with the fence",
      });
      return "go on";
    }
    throw err;
  }

  if (reservation === "owned_elsewhere") {
    // Another runner holds this message or is still deciding the sender's reply.
    return "go on";
  }
  if (reservation === "throttled") {
    result.examined += 1;
    result.throttled += 1;
    return "go on";
  }
  const claim = reservation;

  const refusal = await beforeSubmission(db, deps, responder, candidate, claim, result, now, log);
  if (refusal) return refusal;
  result.examined += 1;

  // ── 4. THE SEND, UNDER ONE DEADLINE ──────────────────────────────────────────────────────
  try {
    await withDeadline(adapter.send({
      from: candidate.ownAddress,
      // The address as STORED, not the normalised one: the normalisation exists to compare
      // addresses, and an envelope is addressed with what the sender actually wrote.
      to: candidate.fromAddress ?? sender,
      // REPLY-ONLY. No subject of its own — see the file header.
      subject: replySubject(candidate.subject),
      text: responder.body,
      messageId: minted,
      // Threading. Omitted rather than invented when the original carried no `Message-ID`.
      ...(candidate.messageIdHeader
        ? {
          inReplyTo: candidate.messageIdHeader,
          // The parent's own chain PLUS the parent, which is what RFC 5322 §3.6.4 asks for and
          // what keeps a long thread from splitting in the recipient's client. The parent alone
          // (which is what the old worker pass sent) threads correctly in most clients and
          // strands the reply in a few.
          references: referencesFor(candidate.inReplyToChain, candidate.messageIdHeader),
        }
        : {}),
      // RFC 3834 §5, on EVERY outgoing reply with no branch that can omit it: it is what stops the
      // recipient's own responder answering this one, and it is the same marker `auto_submitted`
      // refuses to reply to. A responder that demands it of others and does not set it is the loop
      // viewed from the other end.
      headers: { "Auto-Submitted": "auto-replied" },
    }), deps.dialMs ?? AWAY_DIAL_MS);
  } catch (err) {
    /* THE MAIL SERVER WAS NEVER OFFERED THE REPLY: nobody has it, so nothing is spent. The reservation
       is released and the reply stays owed, and the mailbox's page ends here, because the answer is the
       server's and not this letter's. `data` keeps its claim: a reader the server refuses stays refused.
       A session that ended at the greeting never named a reader. */
    if (err instanceof SendNotSubmitted && (err.step !== "data" || endedAtGreeting(err))) {
      await release(db, claim);
      result.examined -= 1;
      result.deferredCandidates += 1;
      log.warn("away_responder_no_send_path", {
        accountId: responder.accountId, mailboxId: candidate.mailboxId, messageId: candidate.id, err,
        reason: "the mail server took no connection, so nothing was sent and the reservation was " +
          "released; the reply is still owed and the next run sends it",
      });
      return "stop";
    }
    /* THE MAIL SERVER TOOK THE REPLY; only its copy in Sent could not be written. It is out for certain, so the
       letter says it was answered. */
    if (err instanceof SentCopyAppendFailed) {
      await finalize(db, claim, "sent", null, minted, now());
      result.sent += 1;
      log.warn("away_reply_sent_without_copy", {
        accountId: responder.accountId, mailboxId: candidate.mailboxId, messageId: candidate.id, err: err.cause,
      });
      return "go on";
    }
    // THE CLAIM STAYS. SMTP is not transactional, so a throw means the delivery is AMBIGUOUS — it
    // may have reached the server before the failure. Releasing the claim would let the next run
    // send a second copy of a reply that was delivered. The interactive send path answers the same
    // ambiguity by probing Sent and NEVER resending; `unverified` is the conservative half of that
    // answer, which is the half an unattended pass can hold on its own. A BREACHED DEADLINE ends
    // here too and for the same reason: a send that did not finish is ambiguous in exactly the way
    // a throw is, and the one thing it may not do is leave the reservation open for ever.
    await finalize(db, claim, "unverified", scrub(err), null, now());
    result.unverified += 1;
    log.error("away_reply_send_failed", {
      accountId: responder.accountId, mailboxId: candidate.mailboxId, messageId: candidate.id,
      err,
      reason: "the reservation is KEPT and the outcome is `unverified` — an SMTP throw is " +
        "ambiguous and a resend risks a duplicate reply to this correspondent; no further reply " +
        "is sent for this message, ever",
    });
    return "go on";
  }

  // ── 5. THE FINALIZE, compare-and-swap ────────────────────────────────────────────────────
  await finalize(db, claim, "sent", null, minted, now());
  result.sent += 1;
  log.info("away_reply_sent", {
    accountId: responder.accountId, mailboxId: candidate.mailboxId, messageId: candidate.id,
    throttle: responder.throttle,
  });
  return "go on";
}

/**
 * A reservation this pass holds, named by its LEDGER ROW. Every ending keys on `id`: the
 * row's `message_id` is provenance that an expunge sets NULL (mail 0118) while the reply is on
 * the wire, and a finalize keyed on it matched nothing and left a delivered reply `pending`.
 */
interface AwayClaim { id: string; accountId: string; sender: string }

/**
 * The reservation transaction — the ledger INSERT and the throttle upsert, committed together.
 * The upsert IS the throttle: a read ("answered in 24 h?") lets two runners both pass before
 * either writes, and for a never-answered sender there is no row to lock. `INSERT … ON CONFLICT
 * (account_id, sender) DO UPDATE SET … WHERE <predicate>` has no gap: one statement, the primary
 * key orders two runners, and zero rows returned is a DECISION, not a race. Same transaction as
 * the ledger row because split they disagree in the direction that sends twice. The one way back
 * is {@link release}, for a refusal that dialled nothing.
 */
async function reserve(
  db: Db, responder: LiveResponder, candidate: Candidate, sender: string,
  textHash: string, minted: string, at: Date,
): Promise<AwayClaim | "throttled" | "owned_elsewhere"> {
  return bridgeTx(db).transaction(async (tx) => {
    /* ── THE ERASURE FENCE, THE FIRST STATEMENT ──────────────────────────────────────────────
     * Both rows this transaction writes carry the CORRESPONDENT'S ADDRESS, and both are tables
     * the Art. 17 sweep empties (`account_settings.ts`'s delete list names them). The candidate
     * and the responder were read before the sweep; without this, a reservation committing after
     * it recreates exactly what the person was told had gone — and the pass then SENDS. First
     * because `deleteAccount` stamps `accounts` as ITS first statement: whichever side wins, the
     * other waits and sees a settled answer. Both refusals are an outcome, never a retry. The
     * MAILBOX is asked too: its removal leaves the row standing, so the account says nothing here.
     */
    await fenceErased(tx, dialect(db), {
      accountId: responder.accountId, mailboxId: candidate.mailboxId,
    });

    const claim = await tx.insert(awayReplies).values({
      accountId: responder.accountId,
      mailboxId: candidate.mailboxId,
      messageId: candidate.id,
      sender,
      outcome: "pending",
      reason: null,
      textHash,
      mintedMessageId: minted,
      decidedAt: at,
      sentAt: null,
    }).onConflictDoNothing({
      target: [awayReplies.accountId, awayReplies.messageId],
    }).returning({ id: awayReplies.id });

    // ANOTHER RUNNER OWNS THIS MESSAGE. Exactly one INSERT wins; the loser stops here having
    // written nothing. There is no read-then-write window for two runners to race through.
    if (claim.length === 0) return "owned_elsewhere";

    /**
     * The predicate — one per throttle member, each watched red by its own mutation. `always`:
     * TRUE, every message answered. `per_message`: the stored hash differs from what the
     * responder says NOW — keyed by the TEXT, never the row's `updated_at`: a save is not an
     * edit, and keying on the row is what made switching the responder off and on re-answer
     * everyone. `per_day`: the last reply is at least 24 h old; `per_week`: at least 7 days.
     * `EXCLUDED` is the row this INSERT proposed, so the SET writes the NEW instant and hash
     * whenever the predicate admits — the next message compares against this reply rather than an
     * older one.
     */
    const cutoff = new Date(
      at.getTime() - (responder.throttle === "per_week" ? WEEK_MS : DAY_MS),
    );
    // The same binder as the in-window predicate above, for the same reason: an instant compared
    // against a timestamp column has no column to take its type from, so each store needs its own
    // literal rather than the server's cast.
    const predicate = responder.throttle === "always"
      ? sql`TRUE`
      : responder.throttle === "per_message"
        ? sql`${awaySenderState.lastTextHash} <> ${textHash}`
        : sql`${awaySenderState.lastRepliedAt} <= ${dialect(db).ts(cutoff)}`;

    const admitted = await tx.insert(awaySenderState).values({
      accountId: responder.accountId,
      sender,
      lastRepliedAt: at,
      lastTextHash: textHash,
    }).onConflictDoUpdate({
      target: [awaySenderState.accountId, awaySenderState.sender],
      set: { lastRepliedAt: at, lastTextHash: textHash },
      setWhere: predicate,
    }).returning({ sender: awaySenderState.sender });

    if (admitted.length === 0) {
      // The other pass may still release its reservation. After the dial deadline a crash cannot
      // keep this letter waiting, and the usual throttle protects against a possible second reply.
      const [pending] = await tx.select({ id: awayReplies.id }).from(awayReplies).where(and(
        eq(awayReplies.accountId, responder.accountId), eq(awayReplies.sender, sender),
        eq(awayReplies.outcome, "pending"), ne(awayReplies.id, claim[0]!.id),
        gt(awayReplies.decidedAt, new Date(at.getTime() - AWAY_DIAL_MS)),
      )).limit(1);
      if (pending) {
        await tx.delete(awayReplies).where(and(eq(awayReplies.accountId, responder.accountId), eq(awayReplies.id, claim[0]!.id)));
        return "owned_elsewhere";
      }
      // THE THROTTLE REFUSED. The ledger row is finalized in this same transaction — the candidate
      // is decided, leaves the set for good, and carries the reason an operator needs.
      //
      // `mintedMessageId` is CLEARED, and that is not tidiness. The id is minted before the
      // reservation so that a crash between the reservation and the send leaves an attributable
      // one; a throttled row had no send, so an id left standing on it would be a `<uuid@domain>`
      // that appears in no Sent folder and never will. The column's whole purpose is to correlate a
      // ledger row with a delivered copy, and a value that correlates with nothing is worse than
      // NULL — it is a thread an operator can pull for as long as they like.
      // scoped-by: claim[0].id is the ledger row this pass claimed above for its own mailbox
      checkBackgroundWrite("away_reply", await tx.update(awayReplies)
        .set({ outcome: "throttled", reason: responder.throttle, sentAt: null, mintedMessageId: null })
        .where(and(eq(awayReplies.id, claim[0]!.id), eq(awayReplies.outcome, "pending"))).returning({ one: sql`1` }));
      return "throttled";
    }
    return { id: claim[0]!.id, accountId: responder.accountId, sender };
  });
}

/**
 * THE TERMINAL WRITE, COMPARE-AND-SWAP on the claim's own row and `outcome='pending'`.
 *
 * The CAS is what makes exactly one writer record an ending. Without it, a late finalizer from a
 * run that was overtaken could turn `sent` into `unverified` — the same defect found in the
 * interactive send path's own finalizers, and the same fix. `sent_at` is written only on `sent`:
 * an `unverified` row has no send instant it can honestly claim.
 */
async function finalize(
  db: Db, claim: AwayClaim,
  outcome: "sent" | "unverified", reason: string | null, minted: string | null, at: Date,
): Promise<void> {
  checkBackgroundWrite("away_reply", await bridgeTx(db).update(awayReplies)
    .set({
      outcome, reason,
      ...(minted ? { mintedMessageId: minted } : {}),
      ...(outcome === "sent" ? { sentAt: at } : {}),
    })
    .where(and(
      eq(awayReplies.id, claim.id),
      eq(awayReplies.accountId, claim.accountId),
      eq(awayReplies.outcome, "pending"),
    )).returning({ one: sql`1` }));
}

/**
 * THE WAY BACK, for a refusal that dialled nothing: the pending row goes, and the sender's throttle
 * state is RE-PROJECTED from the ledger rather than restored from a snapshot. The state is the
 * projection of the reservations still standing (`sent`, `unverified`, `pending`, each carrying the
 * instant and hash its upsert wrote): the newest one is put back, and with none left the row goes
 * unless it carries a bounce. A snapshot is exact only while no sibling reservation on the same
 * sender interleaves; a sibling's upsert takes the row lock and lands after this commits, so the
 * projection is exact under every throttle. Deletes and updates only, so it recreates nothing an
 * erasure took.
 */
async function release(db: Db, claim: AwayClaim): Promise<void> {
  await bridgeTx(db).transaction(async (tx) => {
    const gone = await tx.delete(awayReplies).where(and(
      eq(awayReplies.id, claim.id),
      eq(awayReplies.accountId, claim.accountId),
      eq(awayReplies.outcome, "pending"),
    )).returning({ id: awayReplies.id });
    // A sweep or a finalize reached the row first; there is nothing of this claim left to undo.
    if (gone.length === 0) return;
    // `text_hash IS NOT NULL`: every row a reservation wrote carries one; a mirrored carrier row
    // (`cloud-mirror.ts`) records a reply this store never reserved and never throttled on.
    const [standing] = await tx.select({ at: awayReplies.decidedAt, textHash: awayReplies.textHash })
      .from(awayReplies)
      .where(and(
        eq(awayReplies.accountId, claim.accountId),
        eq(awayReplies.sender, claim.sender),
        inArray(awayReplies.outcome, ["sent", "unverified", "pending"]),
        isNotNull(awayReplies.textHash),
      ))
      .orderBy(desc(awayReplies.decidedAt))
      .limit(1);
    if (standing) {
      checkBackgroundWrite("away_sender", await tx.update(awaySenderState)
        .set({ lastRepliedAt: standing.at, lastTextHash: standing.textHash! })
        .where(and(
          eq(awaySenderState.accountId, claim.accountId), eq(awaySenderState.sender, claim.sender),
        )).returning({ one: sql`1` }));
    } else {
      await tx.delete(awaySenderState).where(and(
        eq(awaySenderState.accountId, claim.accountId), eq(awaySenderState.sender, claim.sender),
        isNull(awaySenderState.undeliverableAt),
      ));
    }
  });
}

/**
 * A DECIDED-AND-NOT-SENT candidate's ledger row. It takes a transaction now — not to make it
 * atomic with anything, but because the ERASURE FENCE needs one: this row carries the
 * correspondent's address into a table the Art. 17 sweep empties, and a suppressed candidate's
 * ledger row recreates it just as surely as a reservation does.
 *
 * `ON CONFLICT DO NOTHING` because a concurrent runner may have reserved this message between
 * the candidate read and here. Its decision is the one that counts — it holds the reservation.
 */
async function recordDecision(
  db: Db, responder: LiveResponder, candidate: Candidate, sender: string,
  outcome: "suppressed", reason: AwaySuppression, textHash: string, at: Date,
): Promise<void> {
  await bridgeTx(db).transaction(async (tx) => {
    await fenceErased(tx, dialect(db), {
      accountId: responder.accountId, mailboxId: candidate.mailboxId,
    });
    await tx.insert(awayReplies).values({
      accountId: responder.accountId,
      mailboxId: candidate.mailboxId,
      messageId: candidate.id,
      sender,
      outcome,
      reason,
      textHash,
      mintedMessageId: null,
      decidedAt: at,
      sentAt: null,
    }).onConflictDoNothing({ target: [awayReplies.accountId, awayReplies.messageId] });
  });
}

/**
 * The `References` chain for the reply: the parent's own chain, then the parent's id LAST. Two
 * bugs it had, both against the header it carried: it tested only whether the parent was the
 * chain's LAST element before appending — a parent appearing MID-chain (`<a> <p> <b>`, what a
 * reordering client or a forwarded thread produces) appended a duplicate, the dedup kept the
 * FIRST occurrence, and the chain's last id was not the message being replied to (RFC 5322 §3.6.4
 * is what strict clients place a reply by). And the trim took the LAST twenty (`slice(-20)`),
 * dropping the thread ROOT — the one id §3.6.4 says to keep when shortening. Trimming now keeps
 * the root and drops from the middle, the shape every shortening mail client uses.
 */
function referencesFor(parentChain: string | null, parentId: string): string {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const id of (parentChain ?? "").split(/\s+/)) {
    // The parent is removed wherever it sits and re-appended below, so it can only ever be last.
    if (id.length === 0 || id === parentId || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  ids.push(parentId);
  if (ids.length <= AWAY_REFERENCES_MAX) return ids.join(" ");
  // Root first, then the most recent tail — never a window that has lost the conversation's id.
  return [ids[0]!, ...ids.slice(-(AWAY_REFERENCES_MAX - 1))].join(" ");
}

/**
 * ONE HEADER AS FLAT TEXT, or null — case-blind over the map's OWN keys, and array values joined.
 *
 * The same accessor shape as `awayHeaderValues` in core and duplicated here for the same narrow
 * reason: it is a loop with no policy in it. The POLICY — which headers forbid an auto-reply — is
 * `awayEligibility`'s and is called, never copied.
 */
function headerText(headers: Record<string, unknown>, name: string): string | null {
  const want = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== want) continue;
    const v = headers[key];
    if (v === null || v === undefined) return null;
    return Array.isArray(v) ? v.map((x) => String(x)).join(" ") : String(v);
  }
  return null;
}

/** The domain of an address, for minting a Message-ID that looks like it came from this mailbox. */
function domainOf(address: string): string {
  const at = address.lastIndexOf("@");
  return at >= 0 ? address.slice(at + 1) : "";
}

/** class + code, never message text — the scrubbing rule `billing_events.error` states. */
function scrub(err: unknown): string {
  const e = err as { name?: unknown; code?: unknown; constructor?: { name?: string } } | null;
  const cls = typeof e?.name === "string" ? e.name : e?.constructor?.name ?? "unknown";
  const code = typeof e?.code === "string" ? e.code : null;
  return code ? `${cls}:${code}` : cls;
}
