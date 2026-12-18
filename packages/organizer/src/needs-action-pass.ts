import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import {
  recordAiUse,
  claimNeedsActionLetter,
  closeMovedNeedsActionLifts,
  folderState,
  messageBodies,
  messages,
  needsActionAttemptKey,
  needsActionLetters,
  readNeedsActionLiftPlaces,
  readNeedsActionRepeats,
  releaseNeedsActionRepeats,
  notGoneSql,
  readGoneMailboxIds,
  readNeedsActionExclusions,
  NEEDS_ACTION_ATTEMPTS_MAX,
  readNeedsActionSince,
  readStandingNeedsActionLifts,
  recordNeedsActionAnswer,
  recordNeedsActionSkip,
  reverseCharge,
  senderIsOwnSql,
  unclaimNeedsActionLetter,
  modelConsentGate,
  readManagedModelPermission,
  readAiSwitch,
  ModelConsentWithdrawn,
  NeedsActionSenderExcluded,
  type AccessPort,
  type AiUsageLine,
  type RefundObligationPort,
  type SpendOutcome,
  type SpendPort,
  type Tx,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import {
  askNeedsAction,
  canonicalDestination,
  classifierHeaderDigest,
  ModelDeclinedError,
  needsActionFits,
  needsActionGate,
  needsActionLiftStands,
  needsActionMatter,
  needsActionSenderKey,
  isNeedsActionExcluded,
  LEGACY_NEWS_FOLDER,
  NEEDS_ACTION_PLACES,
  ScreenerInputBudgetError,
  silentLogger,
  type ClassifierPort,
  type Logger,
  type NeedsActionLetter,
} from "@trafficflow/core/mail";
import { readScreeningEvidence } from "@trafficflow/core/adapters/drizzle-repo";
import type { PreparedSignature, SignatureCheck } from "@trafficflow/core/adapters/dkim";
import { usageLineOf, type UsageHook } from "./ai-usage-line.js";
import { DatabaseFaultError } from "./dead-letter.js";

/* ACTION (Needs action in code) — the opt-in check of new letters in News and Receipts. Shaped as
 * `screener-auto-suggest.ts`, the other automatic metered pass: it runs only with a model and a meter
 * (or a host that DECLARES it is unmetered), only after the account's own switch
 * (`account_settings.needs_action_at`, which is also the watermark: no letter that ARRIVED before it is
 * ever read, however late it is stored; Screened out only on its own switch, from its own watermark), at most {@link NEEDS_ACTION_BATCH} questions per account per
 * run, `spend()` before every model call and the first account-level refusal stopping the account. Each
 * letter is judged ONCE: its `needs_action_letters` row is the claim, taken before the spend; a refused
 * spend gives the attempt back. Spam is never read. A free gate first (the stored authentication verdict, the
 * identity check, Excluded, and whether the question fits; where the provider said
 * nothing, the sender's signature kept at intake, its key looked up here within the run's own allowance and
 * believed for this question alone), then the repeat check: while an UNREAD lift of the same matter stands, the
 * letter is not asked about and not lifted again, and once none stands (read, Done, sent back) it is asked after
 * all. Only then the one narrow question. Only a stored answer keeps the charge. A `yes` lifts the letter into
 * Action; its own place and rules never change. Each run first closes, as `moved`, a lift whose letter left its
 * own place a while ago ({@link NEEDS_ACTION_MOVED_AFTER_MS}). */

/** The most letters one run asks about, per account: a rounding error against any allowance. */
export const NEEDS_ACTION_BATCH = 10;

/**
 * A lift whose letter has stood outside its own place this long is closed as `moved`. Every device already
 * leaves it out of Action at the move itself; the wait lets the move's own Undo (a move back) find the lift
 * still open.
 */
export const NEEDS_ACTION_MOVED_AFTER_MS = 10 * 60_000;

/** The most letters one run reads, asked or gated, per account. */
const PAGE = 40;

/** New mail only: a letter that arrived longer ago than this is never read, whatever the switch says. */
export const NEEDS_ACTION_FRESH_MS = 3 * 24 * 60 * 60_000;

/**
 * The arrival key (`Dialect.arrivalKey`) lies at most this far before the arrival itself, so a range on it
 * this much wider than the arrival bound walks the account's arrival index and misses nothing.
 */
const ARRIVAL_KEY_SLACK_MS = 48 * 60 * 60_000;

/**
 * The candidate folders as stored: News (both names), Receipts and Screened out. Never the Screener (a letter
 * waiting there is not where it will stay, so it is left unclaimed and read once it lands), never Spam.
 */
const STORED_PLACES = [...NEEDS_ACTION_PLACES, LEGACY_NEWS_FOLDER];

/** Screened out: read only while "Also check Screened out" is on, and only what arrived after it was. */
const SCREENED_OUT = "ohmail/Screened";

/** Every other candidate place, read whenever the check is on. */
const ALWAYS_PLACES = STORED_PLACES.filter((p) => p !== SCREENED_OUT);

/** The spend door the worker hands the pass: the meter where the host has one, else a declared unmetered host. */
export function needsActionMeter(
  spend: (SpendPort & AccessPort) | undefined,
): Pick<NeedsActionPassDeps, "credits" | "access" | "unmetered"> {
  // A self-hosted server with a model has no ledger: it runs the check, free, as its other AI passes do.
  return spend ? { credits: spend, access: spend } : { unmetered: true };
}

export interface NeedsActionPassDeps {
  accountId: string;
  /** The model for this run. Absent (none configured, or the circuit is open) ⇒ the pass does nothing. */
  classifier?: ClassifierPort;
  /** The account's spend gate. Absent ⇒ the pass does nothing unless {@link unmetered} says so. */
  credits?: SpendPort;
  /** The managed consent read (`accounts.ai_enabled` through the program), where the host has one. */
  access?: AccessPort;
  /** A host with no ledger declares it; an absent gate alone is never read as permission. */
  unmetered?: true;
  obligations?: RefundObligationPort;
  /** Each model call's usage, carried on the letter's release. */
  usageHook?: UsageHook;
  until?: () => boolean;
  /** The tail runner's hook for database faults the pass contains. */
  noteFault?: (err: unknown) => void;
  log?: Logger;
  now?: () => Date;
  /** Test seam. Default {@link NEEDS_ACTION_BATCH}. */
  batch?: number;
  /**
   * The key lookups for a signature kept at intake (`needs_action_letters.signature`), within one allowance
   * per run. Absent (no resolver on this host): such a letter reads as unauthenticated.
   */
  signatures?: Pick<SignatureCheck, "verifyPrepared" | "cycleBudget">;
}

export interface NeedsActionPassResult {
  /** False ⇒ nothing was read past the switch: off, or no model or meter. */
  ran: boolean;
  /** Letters the model was asked about. */
  asked: number;
  /** Letters lifted into Action. */
  lifted: number;
  /** Letters judged by the free gate alone. */
  skipped: number;
  stopped?: "out_of_credits" | "spend_unavailable" | "ai_disabled" | "model_unavailable" | "consent";
}

interface Candidate {
  messageId: string;
  mailboxId: string;
  threadId: string | null;
  /** The server's receipt, the sender's date only where none was recorded: the question's `arrived`. */
  arrivedAt: Date | null;
  fromAddress: string;
  fromName: string | null;
  subject: string;
  snippet: string;
  text: string;
  folder: string;
  authVerdict: string | null;
  /** The sender's signatures as read at intake, where the provider said nothing; null for none. */
  signature: string | null;
  senderCheck: string | null;
  unconfirmedHold: boolean;
  noAi: boolean;
  placed: boolean;
  own: boolean;
  hasAttachments: boolean;
}

const EMPTY = (): NeedsActionPassResult => ({ ran: false, asked: 0, lifted: 0, skipped: 0 });

/** The mixed tail runner needs the origin of a rejected database operation. */
async function actionQuery<T>(query: () => Promise<T>): Promise<T> {
  try {
    return await query();
  } catch (err) {
    throw err instanceof DatabaseFaultError ? err : new DatabaseFaultError("needsActionPass", err);
  }
}

/** A failed dispatch check closes permission before anything leaves for the model. */
async function dispatchQuery<T>(deps: NeedsActionPassDeps, query: () => Promise<T>): Promise<T> {
  try {
    return await query();
  } catch (err) {
    deps.noteFault?.(err);
    throw new ModelConsentWithdrawn(undefined, { cause: err });
  }
}

/** Expire pending evidence even when this account cannot ask a question. */
export async function needsActionPass(db: Tx, deps: NeedsActionPassDeps): Promise<NeedsActionPassResult> {
  const { accountId, classifier, credits: gate } = deps;
  const log = deps.log ?? silentLogger;
  const { since, screenedSince: screened } = await actionQuery(() =>
    readNeedsActionSince(db, accountId, "both"),
  );
  const now = deps.now?.() ?? new Date();
  const fresh = freshSince(since, now);
  await actionQuery(() => expireEvidence(db, accountId, fresh));
  if (since === null || !classifier?.rewriteScreener || (!gate && !deps.unmetered)) return EMPTY();
  const result: NeedsActionPassResult = { ...EMPTY(), ran: true };
  const { excluded, page } = await actionQuery(async () => {
    await closeMoved(db, accountId, now);
    const excluded = new Set((await readNeedsActionExclusions(db, accountId)).map((e) => e.value));
    await releaseRepeats(db, accountId, fresh);
    return { excluded, page: await selectCandidates(db, accountId, since, now, screened) };
  });
  const consent = modelConsentGate(async () => {
    if (deps.access && !(await readManagedModelPermission(accountId, deps.access))) return false;
    return dispatchQuery(deps, async () => {
      if ((await readAiSwitch(db, accountId)) !== true) return false;
      const { since: current, screenedSince: screenedNow } = await readNeedsActionSince(
        db,
        accountId,
        "both",
      );
      return (
        current !== null && current.getTime() === since.getTime() && stamp(screenedNow) === stamp(screened)
      );
    });
  });
  const ask = classifier.rewriteScreener.bind(classifier);
  const batch = deps.batch ?? NEEDS_ACTION_BATCH;
  const lookups = deps.signatures?.cycleBudget();
  for (const c of page) {
    if (result.asked >= batch || deps.until?.()) break;
    const domain = needsActionSenderKey(c.fromAddress);
    const facts = { ...c, placedByPerson: c.placed };
    let skip = needsActionGate(facts, excluded);
    // Waiting is not final: the letter is left unclaimed and read where it lands.
    if (skip === "waiting") continue;
    if (skip === "not_authenticated" && c.authVerdict === "unavailable" && c.signature !== null) {
      // The provider said nothing: the sender's signature, for this question alone.
      const signed = await signatureOf(deps, c.signature, lookups, log);
      if (signed === "later") continue;
      if (signed === "pass") skip = needsActionGate({ ...facts, authVerdict: "pass" }, excluded);
    }
    const letter = skip === null ? await actionQuery(() => letterOf(db, accountId, c)) : null;
    if (letter === null || !needsActionFits(letter)) {
      // Gated out for free, or a question too large to ask: judged once, never claimed or charged.
      await actionQuery(() => recordNeedsActionSkip(db, accountId, c.messageId, domain));
      result.skipped++;
      continue;
    }
    // ONE LIFT PER MATTER: a repeat of an unread lift that still stands is not asked about, not lifted, not
    // charged, and is given back once no unread lift of its matter stands.
    const matter = needsActionMatter(c.fromAddress, c.subject);
    if (await actionQuery(() => repeatsStandingLift(db, accountId, { messageId: c.messageId, matter }))) {
      await actionQuery(() => recordNeedsActionSkip(db, accountId, c.messageId, domain, matter));
      result.skipped++;
      continue;
    }
    if (deps.until?.()) break;
    if (!(await consentAllows(consent))) {
      result.stopped = "consent";
      break;
    }
    // The run's list was read at its start: a sender excluded since is not claimed or charged.
    if (await actionQuery(() => excludedNow(db, accountId, c.fromAddress))) {
      await actionQuery(() => recordNeedsActionSkip(db, accountId, c.messageId, domain));
      result.skipped++;
      continue;
    }
    if (!(await actionQuery(() => claimNeedsActionLetter(db, accountId, c.messageId, domain, matter))))
      continue;
    const stop = await askOne(db, deps, { c, letter, ask, consent, result, log, since, screened });
    if (stop) {
      result.stopped = stop;
      break;
    }
  }
  if (result.asked > 0 || result.stopped) {
    log.info("needs_action_pass", {
      accountId,
      asked: result.asked,
      lifted: result.lifted,
      skipped: result.skipped,
      ...(result.stopped ? { stopped: result.stopped } : {}),
    });
  }
  return result;
}

/** Whether an UNREAD open lift of the same matter still stands. */
async function repeatsStandingLift(
  db: Tx,
  accountId: string,
  o: { messageId: string; matter: string },
): Promise<boolean> {
  const open = await readStandingNeedsActionLifts(db, accountId, o);
  return open.some((l) => needsActionLiftStands(l.place, l.folder));
}

/** The earliest arrival the pass reads: the switch, or {@link NEEDS_ACTION_FRESH_MS} ago. */
function freshSince(since: Date | null, now: Date): Date {
  return new Date(Math.max(since?.getTime() ?? -Infinity, now.getTime() - NEEDS_ACTION_FRESH_MS));
}

/**
 * CLOSE THE LIFTS WHOSE LETTER LEFT ITS OWN PLACE (To Ohbox, any move) at least
 * {@link NEEDS_ACTION_MOVED_AFTER_MS} ago, as `moved`: a move back later no longer brings them into Action.
 */
async function closeMoved(db: Tx, accountId: string, now: Date): Promise<void> {
  const before = new Date(now.getTime() - NEEDS_ACTION_MOVED_AFTER_MS);
  const selected = await readNeedsActionLiftPlaces(db, accountId, before, 200, true);
  await closeMovedNeedsActionLifts(
    db,
    accountId,
    selected.map((p) => p.messageId),
    now,
    { before, selected },
  );
}

/**
 * GIVE REPEATS BACK once no unread lift of their matter stands (read, Done, sent back, or its letter moved):
 * they are read as new letters and pass through the current exclusions before being asked about.
 */
async function releaseRepeats(db: Tx, accountId: string, after: Date): Promise<void> {
  const repeats = await readNeedsActionRepeats(db, accountId, after);
  await releaseNeedsActionRepeats(
    db,
    accountId,
    repeats.map((r) => r.messageId),
  );
}

/**
 * The signature kept at intake, its keys looked up within the run's allowance: `pass`, `no`, or `later` when
 * the allowance ran out first (the letter waits for the next run).
 */
async function signatureOf(
  deps: NeedsActionPassDeps,
  kept: string,
  lookups: ReturnType<SignatureCheck["cycleBudget"]> | undefined,
  log: Logger,
): Promise<"pass" | "no" | "later"> {
  if (!deps.signatures) return "no";
  let prepared: PreparedSignature[];
  try {
    const parsed: unknown = JSON.parse(kept);
    if (!Array.isArray(parsed)) return "no";
    prepared = parsed as PreparedSignature[];
  } catch {
    // Malformed stored signature.
    return "no";
  }
  const r = await deps.signatures.verifyPrepared(prepared, lookups).catch(() => {
    // A failed signature verification.
    return { verdict: "unavailable" as const, reason: "fault" as const };
  });
  log.info("needs_action_dkim", { reason: r.reason });
  if (r.verdict === "pass") return "pass";
  return r.reason === "key_budget" ? "later" : "no";
}

/** Whether the sender is on the account's Excluded list as it stands NOW, not as the run read it. */
async function excludedNow(db: Tx, accountId: string, fromAddress: string): Promise<boolean> {
  const held = new Set((await readNeedsActionExclusions(db, accountId)).map((e) => e.value));
  return isNeedsActionExcluded(fromAddress, held);
}

/** The account's AI consent, asked before anything is claimed or spent. */
async function consentAllows(consent: ReturnType<typeof modelConsentGate>): Promise<boolean> {
  return consent.allowed();
}

/** The cycle ran out of time before the next dispatch. Leave the letter for another turn. */
export class ActionBudgetExpired extends Error {
  override readonly name = "ActionBudgetExpired";
}

type Ask = NonNullable<ClassifierPort["rewriteScreener"]>;

/** Why a refused spend stops the run; `undefined` for `inflight`, which another caller is buying. */
function refusalOf(charge: SpendOutcome): NeedsActionPassResult["stopped"] | undefined {
  if (charge.verdict === "inflight") return undefined;
  if (charge.verdict === "insufficient") return "out_of_credits";
  return charge.verdict === "refused" && charge.reason === "ai_disabled"
    ? "ai_disabled"
    : "spend_unavailable";
}

/**
 * One claimed letter: spend, ask, store. Answers why the run stops, or nothing to go on. A refused spend
 * gives the attempt back (the letter waits for credits). ONLY A STORED ANSWER KEEPS THE CHARGE: a decline,
 * a question that would not fit, a provider fault and a withdrawn consent all give it back, as
 * `screener-auto-suggest` does, so a letter given up on, aged out or switched off never cost anything.
 */
async function askOne(
  db: Tx,
  deps: NeedsActionPassDeps,
  o: {
    c: Candidate;
    since: Date;
    screened: Date | null;
    letter: NeedsActionLetter;
    ask: Ask;
    consent: ReturnType<typeof modelConsentGate>;
    result: NeedsActionPassResult;
    log: Logger;
  },
): Promise<NeedsActionPassResult["stopped"] | undefined> {
  const { accountId, credits: gate } = deps;
  const { c, result, log } = o;
  const attemptKey = needsActionAttemptKey(c.messageId);
  const screened = c.folder === SCREENED_OUT;
  const meta = {
    mailboxId: c.mailboxId,
    messageId: c.messageId,
    actionCategory: screened ? "screened" : "streams",
  };
  let charge: SpendOutcome | undefined;
  if (gate) {
    charge = await gate.spend(accountId, "classify_ingest", attemptKey, meta);
    if (charge.verdict !== "ok" && charge.verdict !== "duplicate") {
      await actionQuery(() => unclaimNeedsActionLetter(db, accountId, c.messageId));
      return refusalOf(charge);
    }
  }
  const usage: AiUsageLine[] = [];
  let answered = false;
  try {
    const onUsage = deps.usageHook
      ? { onUsage: deps.usageHook((r) => usage.push(usageLineOf(r, accountId, "classify_ingest"))) }
      : {};
    let answer: Awaited<ReturnType<typeof askNeedsAction>>;
    try {
      answer = await askNeedsAction(o.ask, o.letter, {
        ...onUsage,
        // Recheck consent and Excluded before every dispatch, including a transport retry.
        beforeDispatch: async () => {
          await o.consent.beforeDispatch();
          if (await dispatchQuery(deps, () => excludedNow(db, accountId, c.fromAddress))) {
            throw new NeedsActionSenderExcluded();
          }
          if (deps.until?.()) throw new ActionBudgetExpired();
        },
      });
    } catch (err) {
      if (err instanceof ActionBudgetExpired) {
        await actionQuery(() => unclaimNeedsActionLetter(db, accountId, c.messageId));
        return undefined;
      }
      if (err instanceof NeedsActionSenderExcluded) {
        await actionQuery(() =>
          recordNeedsActionSkip(db, accountId, c.messageId, needsActionSenderKey(c.fromAddress)),
        );
        result.skipped++;
        return undefined;
      }
      if (err instanceof ModelConsentWithdrawn) return "consent";
      if (err instanceof ModelDeclinedError || err instanceof ScreenerInputBudgetError) {
        await actionQuery(() =>
          recordNeedsActionSkip(db, accountId, c.messageId, needsActionSenderKey(c.fromAddress)),
        );
        if (err instanceof ModelDeclinedError) result.asked++;
        else result.skipped++;
        return undefined;
      }
      // Only a retryable claim keeps its evidence.
      await actionQuery(async () => {
        await db
          .update(needsActionLetters)
          .set({ verdict: "skipped", signature: null })
          .where(
            and(
              eq(needsActionLetters.accountId, accountId),
              eq(needsActionLetters.messageId, c.messageId),
              eq(needsActionLetters.verdict, "pending"),
              eq(needsActionLetters.attempts, NEEDS_ACTION_ATTEMPTS_MAX),
            ),
          );
      });
      log.warn("needs_action_model_failed", { accountId, messageId: c.messageId, err });
      return "model_unavailable";
    }
    result.asked++;
    answered = await actionQuery(() =>
      recordNeedsActionAnswer(db, {
        accountId,
        messageId: c.messageId,
        yes: answer.needsAction,
        reason: answer.reason,
        deadline: answer.deadline,
        place: c.folder,
        watermark: {
          since: o.since,
          screenedSince: c.folder === SCREENED_OUT ? o.screened : null,
          sender: c.fromAddress,
        },
      }),
    );
    if (!answered) await actionQuery(() => unclaimNeedsActionLetter(db, accountId, c.messageId));
    if (answered && !gate) await recordAiUse(db, accountId, screened ? "actionScreened" : "actionStreams");
    if (answered && answer.needsAction) result.lifted++;
    return undefined;
  } finally {
    // ONE RELEASE per spend, on every exit, and after the store: a claim left held answers `inflight`
    // until it expires. Every exit but a stored answer reverses a charge this attempt made.
    if (gate && charge)
      await releaseCharge(gate, deps, { attemptKey, meta, charge, keep: answered, usage, log });
  }
}

async function releaseCharge(
  gate: SpendPort,
  deps: NeedsActionPassDeps,
  r: {
    attemptKey: string;
    meta: { mailboxId: string; messageId: string };
    charge: SpendOutcome;
    keep: boolean;
    usage: AiUsageLine[];
    log: Logger;
  },
): Promise<void> {
  const { accountId } = deps;
  const lines = r.usage.length ? { usage: r.usage } : {};
  try {
    // A `duplicate` is a previous run's open paid attempt this run resumed: with no answer stored, that charge
    // is given back too, or the letter skipped here would have paid for nothing.
    if (!r.keep && (r.charge.verdict === "ok" || r.charge.verdict === "duplicate")) {
      await reverseCharge(
        gate,
        deps.obligations,
        {
          accountId,
          action: "classify_ingest",
          attemptKey: r.attemptKey,
          attempt: r.charge.attempt,
          reason: "drafter_failed",
          meta: r.meta,
          ...lines,
        },
        (f) => {
          if (f.fact !== "no_store") deps.noteFault?.(f.err);
          r.log.warn("needs_action_refund", { accountId, messageId: r.meta.messageId, fact: f.fact });
        },
      );
    } else {
      await gate.release(accountId, {
        action: "classify_ingest",
        attemptKey: r.attemptKey,
        refund: false,
        meta: r.meta,
        ...lines,
      });
    }
  } catch (err) {
    r.log.warn("needs_action_release_failed", { accountId, messageId: r.meta.messageId, err });
  }
}

/** The letter as the question reads it: the stored start of its text (else its preview) and its header labels. */
async function letterOf(db: Tx, accountId: string, c: Candidate): Promise<NeedsActionLetter> {
  const evidence = await readScreeningEvidence(db, accountId, [c.messageId]);
  return {
    fromAddress: c.fromAddress,
    fromName: c.fromName,
    subject: c.subject,
    text: c.text.trim() !== "" ? c.text : c.snippet,
    headersDigest: classifierHeaderDigest(evidence.get(c.messageId)?.headers),
    arrivedAt: c.arrivedAt,
  };
}

/**
 * THE PAGE: letters that ARRIVED after the switch and within {@link NEEDS_ACTION_FRESH_MS}, standing
 * in News or Receipts (Screened out on its switch), never judged (or judged `pending`: an attempt that never answered), oldest first.
 * Arrival is the server's own receipt (`arrived_at`, INTERNALDATE), the sender's date only where none was
 * recorded; never `created_at`, which is when this store took the row: an import, a resync or a mailbox
 * added after the switch stores old mail late, and old mail is never read. The range walks the account's
 * arrival index (`messages_account_arrival_key_idx`); a removed mailbox's mail is left out.
 */
const stamp = (at: Date | null): number | null => (at === null ? null : at.getTime());

/** Pending evidence outside the arrival window no longer reaches candidate selection. */
async function expireEvidence(db: Tx, accountId: string, fresh: Date): Promise<void> {
  const pending = and(
    eq(needsActionLetters.accountId, accountId),
    eq(needsActionLetters.verdict, "pending"),
    isNotNull(needsActionLetters.signature),
  );
  const expired = await db
    .select({ id: needsActionLetters.messageId })
    .from(needsActionLetters)
    .innerJoin(
      messages,
      and(eq(messages.id, needsActionLetters.messageId), eq(messages.accountId, accountId)),
    )
    .where(and(pending, sql`coalesce(${messages.arrivedAt}, ${messages.date}) <= ${dialect(db).ts(fresh)}`))
    .limit(PAGE);
  if (expired.length)
    await db
      .update(needsActionLetters)
      .set({ signature: null })
      .where(
        and(
          pending,
          inArray(
            needsActionLetters.messageId,
            expired.map((r) => r.id),
          ),
        ),
      );
}

async function selectCandidates(
  db: Tx,
  accountId: string,
  since: Date,
  now: Date,
  screened: Date | null,
): Promise<Candidate[]> {
  const d = dialect(db);
  const gone = await readGoneMailboxIds(db, accountId);
  const fresh = freshSince(since, now);
  const key = d.arrivalKey(sql`${messages.date}`, sql`${messages.arrivedAt}`);
  const rows = await db
    .select({
      messageId: messages.id,
      mailboxId: messages.mailboxId,
      threadId: messages.threadId,
      arrivedAt: sql`coalesce(${messages.arrivedAt}, ${messages.date})`.mapWith(messages.arrivedAt),
      fromAddress: messages.fromAddress,
      fromName: messages.fromName,
      subject: messages.subject,
      snippet: messages.snippet,
      text: sql<string | null>`(select substr(mb.text, 1, 1200) from ${messageBodies} mb
      where mb.message_id = ${messages.id} and mb.account_id = ${messages.accountId} limit 1)`,
      folder: folderState.desiredFolder,
      decidedAt: folderState.decidedAt,
      authVerdict: messages.authVerdict,
      signature: needsActionLetters.signature,
      senderCheck: messages.senderCheck,
      unconfirmedHold: messages.unconfirmedHold,
      noAi: messages.noAi,
      hasAttachments: messages.hasAttachments,
      own: sql<unknown>`case when ${senderIsOwnSql(d, accountId, sql`lower(${messages.fromAddress})`)} then 1 else 0 end`,
    })
    .from(messages)
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .leftJoin(
      needsActionLetters,
      and(eq(needsActionLetters.messageId, messages.id), eq(needsActionLetters.accountId, accountId)),
    )
    .where(
      and(
        eq(messages.accountId, accountId),
        sql`${key} > ${d.ts(new Date(fresh.getTime() - ARRIVAL_KEY_SLACK_MS))}`,
        sql`coalesce(${messages.arrivedAt}, ${messages.date}) > ${d.ts(fresh)}`,
        isNull(messages.deletedAt),
        screened === null
          ? inArray(folderState.desiredFolder, ALWAYS_PLACES)
          : or(
              inArray(folderState.desiredFolder, ALWAYS_PLACES),
              and(
                eq(folderState.desiredFolder, SCREENED_OUT),
                sql`coalesce(${messages.arrivedAt}, ${messages.date}) > ${d.ts(screened)}`,
              ),
            ),
        or(isNull(needsActionLetters.messageId), eq(needsActionLetters.verdict, "pending")),
        notGoneSql(d, messages.mailboxId, gone),
      ),
    )
    .orderBy(asc(key), asc(messages.id))
    .limit(PAGE);
  return rows.map((r) => ({
    messageId: r.messageId,
    mailboxId: r.mailboxId,
    threadId: r.threadId ?? null,
    arrivedAt: r.arrivedAt instanceof Date && Number.isFinite(r.arrivedAt.getTime()) ? r.arrivedAt : null,
    fromAddress: r.fromAddress.toLowerCase(),
    fromName: r.fromName,
    subject: r.subject,
    snippet: r.snippet,
    text: r.text ?? "",
    folder: canonicalDestination(r.folder),
    authVerdict: r.authVerdict,
    signature: r.signature ?? null,
    senderCheck: r.senderCheck,
    unconfirmedHold: r.unconfirmedHold === true,
    noAi: r.noAi === true,
    placed: r.decidedAt != null,
    own: r.own === true || r.own === 1,
    hasAttachments: r.hasAttachments === true,
  }));
}
