import { randomUUID } from "node:crypto";
import type { ThrottleKeys } from "./auth/throttle-keys.js";
import { and, asc, eq, exists, gt, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { checkBackgroundWrite, accounts, users, accountSettings, mailboxes } from "@trafficflow/db";
import { accountLifecycleNotices } from "@trafficflow/db/cloud";
import type { AccessLifecycle, AccessTrial, AccessVerdict, ReleaseOutcome } from "@trafficflow/db";
import { bridgeDb, bridgeTx, assertPassWalk, passContext, type Db, type PassContext, type PassRoster, type UnboundDb } from "./context.js";
import { silentLogger, type Logger } from "@trafficflow/core";
import {
  deleteAccount,
  acceptAccountErasure,
  accountErasureNeedsBackground,
  releaseAcceptedErasure,
} from "./account-deletion-service.js";
import type { MailContext } from "./mail/index.js";

/**
 * THE ACCOUNT-LIFECYCLE PASS (cloud 0040, the wall) — the reminder mails, and naming the
 * erasures. It iterates `accounts WHERE erased_at IS NULL` having at least one user, acts only on a
 * verdict the plane ANSWERED, and owes at most one mail per FACT: idempotency is the
 * `account_lifecycle_notices` PRIMARY KEY (account, kind, anchor), `anchor` the plane's own ISO
 * instant. A re-run inserts nothing, a NEW closure is a new anchor. A row is a claim until
 * `delivered_at` (cloud 0052) says the provider took the mail. Due erasures are NAMED
 * (`erasureDue`) and each is erased in its own call by {@link eraseOneDueAccount}, which with
 * `DELETE /account` is the only caller of `deleteAccount`, and only after the erasure-week warning
 * for that date was delivered. The sweep stops at its budget with `next`. Behind its own switch it
 * also owes one connect reminder per account with no mailbox and a trial begun at or after the
 * switch-on (cloud 0053). The same switch controls expiry of empty unconfirmed signups.
 * Only a valid send configuration writes. Its trial cutoff applies to reminders alone.
 */

/** How far ahead the trial reminder looks — "two days left", the flow's own words. */
export const TRIAL_REMINDER_AHEAD_MS = 2 * 24 * 60 * 60 * 1000;
/** How far ahead the erasure reminder looks. */
export const ERASURE_REMINDER_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;
/** The slack past `erasureAt` before anything is erased. */
export const ERASURE_SLACK_MS = 24 * 60 * 60 * 1000;
/** How old an undelivered claim is before a pass claims it again: a skipped send, or a pass that died. */
export const NOTICE_CLAIM_STALE_MS = 60 * 60 * 1000;
/** One sweep's wall clock, under the platform's 60 s ceiling; checked before every chunk. */
export const ACCOUNT_LIFECYCLE_BUDGET_MS = 45_000;
/** Due erasures one sweep names before it stops and answers `next` — bounds the answer's size. */
export const ERASURE_DUE_PER_RUN = 100;
/** How long after its start a trial with no mailbox is reminded: whoever connects in a day hears nothing. */
export const CONNECT_REMINDER_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * The connect reminder's switch (`TF_CONNECT_REMINDER` on the managed host). `log`, the default: the
 * pass names each reminder it would send and writes nothing. `send`: it claims and sends them, only
 * beside its cutoff ({@link readConnectReminderSwitch}).
 */
export type ConnectReminderMode = "log" | "send";

/**
 * The switch as one pass reads it. `send` carries its cutoff (`TF_CONNECT_REMINDER_SINCE`) and reminds
 * only trials begun at or after it, so a switch-on never reaches the trials that began before. `send`
 * without one that is an instant is `refused`: it reminds nobody, never every trial. `log` keeps a
 * cutoff it can read, for its count.
 */
export type ConnectReminderSwitch =
  | { mode: "log"; since: Date | null }
  | { mode: "send"; since: Date }
  | { mode: "refused"; why: "not_set" | "not_an_instant" };

/** A full ISO 8601 instant with its zone, as `toISOString` or `date -Iseconds` prints it, each field in range. */
const ISO_INSTANT =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/**
 * The switch from the host's two values. The cutoff is read only as a full instant with its zone: a
 * date alone, a number or a local time can name an earlier instant than meant, and an earlier cutoff
 * reaches trials that were to be held. The 30th of February is no day, where `Date.parse` reads the
 * 2nd of March.
 */
export function readConnectReminderSwitch(
  mode: ConnectReminderMode | undefined, since: string | null | undefined,
): ConnectReminderSwitch {
  const text = since?.trim() ?? "";
  const m = ISO_INSTANT.exec(text);
  const ms = m && new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)).getUTCDate() === +m[3]! ? Date.parse(text) : Number.NaN;
  const at = Number.isFinite(ms) ? new Date(ms) : null;
  if (mode !== "send") return { mode: "log", since: at };
  if (at !== null) return { mode: "send", since: at };
  return { mode: "refused", why: text === "" ? "not_set" : "not_an_instant" };
}

/** Whether a trial that began at `start` is one the cutoff admits: begun at it or after. */
const fromCutoff = (start: Date, since: Date): boolean => start.getTime() >= since.getTime();

/**
 * The one method this pass needs of `MailService` — structural, so the API's dependency bag
 * (compiled by every host) can declare it without naming the hosted mail barrel.
 */
export interface LifecycleNoticeMailer {
  sendLifecycleNotice(
    ctx: MailContext,
    input: {
      to: string;
      kind: "trial_two_days" | "closed" | "erasure_week";
      locale: "en" | "de";
      anchor: Date;
      erasureAt: Date | null;
      noMailbox: boolean;
      /** A closure that is a trial's end: the day the trial ended. Absent for a paid plan's closure. */
      trialEnded?: Date | null;
    },
    // The WEAKEST shape the pass reads — `status` alone — so the API's structural declaration of
    // this method (which cannot name `MailSendResult`) satisfies it; `MailService`'s own richer
    // result remains assignable.
  ): Promise<{ status: "sent" | "skipped" | "failed" }>;
  /** The connect reminder; a mailer without it leaves the reminder unmailable. */
  sendConnectReminder?(
    ctx: MailContext,
    input: { to: string; locale: "en" | "de"; anchor: Date },
  ): Promise<{ status: "sent" | "skipped" | "failed" }>;
}

export interface AccountLifecyclePassDeps {
  roster?: PassRoster;
  /** The sign-in throttle keyer, so an erasure reaches the rows keyed by an address hash. */
  throttleKeys?: ThrottleKeys;
  /**
   * The entitlements program, or what a route composes from it. Never throws (the port's rule).
   * No `access`: its fault arm answers the last verdict known, and nothing this pass does — a
   * notice or an erasure — may rest on a verdict the program did not give.
   */
  port: {
    accessOrFault(accountId: string): Promise<AccessVerdict | "fault">;
    releaseAccount(accountId: string): Promise<ReleaseOutcome>;
  };
  /**
   * Customer mail, or `null` on a deployment with none — an owed notice is then REPORTED and not
   * claimed, so the row cannot say "sent" about a mail that never existed and the mails go out
   * once a mailer is configured.
   */
  mail: LifecycleNoticeMailer | null;
  now: () => Date;
  log?: Logger;
  /** Accounts read from the plane at once. The plane's own budget bounds each call. */
  concurrency?: number;
  /** Go on after this account id — the previous sweep's `next`. */
  after?: string | null;
  /** Test seams: the wall-clock budget and the clock it is read from. */
  budgetMs?: number;
  clock?: () => number;
  /** The connect reminder's switch; absent is `log`. */
  connectReminder?: ConnectReminderMode;
  /** `TF_CONNECT_REMINDER_SINCE` as the host read it: the instant `send` counts from, judged by the pass. */
  connectReminderSince?: string | null;
  /**
   * THE MAILS ALONE. The pass is poked every hour so that a closure's mail reaches a person within the hour;
   * what cannot be taken back keeps the one pass of the day it always had. With this set the pass sends what
   * is owed and does nothing else: it expires no unconfirmed signup and names no account for erasure.
   */
  noticesOnly?: boolean;
}

export interface AccountLifecyclePassResult {
  /** Accounts iterated (erased ones never enter). */
  accounts: number;
  /** Verdicts that carried a lifecycle block. Old plane ⇒ 0, and nothing else happens. */
  withLifecycle: number;
  signupsExpired: number;
  signupsWouldExpire: number;
  /** Notices newly claimed AND delivered, by kind. */
  sent: { trial_two_days: number; closed: number; erasure_week: number; connect_reminder: number };
  /**
   * The switch this pass ran under (`refused`: `send` beside no cutoff that is an instant) and its
   * cutoff. `owed`: the reminders named (`log`, every trial owed one) or claimed (`send`). `owedSince`,
   * in `log` mode beside a cutoff: how many of `owed` began at or after it, which `send` would claim.
   */
  connectReminder: { mode: ConnectReminderSwitch["mode"]; since: string | null; owed: number; owedSince: number | null };
  /** Notices claimed and not delivered: every recipient skipped, or none was left. Sent again once stale. */
  skipped: number;
  /** Owed notices left unclaimed because no mailer is configured. */
  unmailable: number;
  /** Accounts whose erasure is due, for {@link eraseOneDueAccount} one at a time. Never erased here. */
  erasureDue: string[];
  /** Per-account faults absorbed (unanswered reads, failed sends). */
  faults: number;
  /** The id to go on after when the budget or the due bound stopped the sweep; null at the end. */
  next: string | null;
}

interface DueNotice {
  kind: "trial_two_days" | "closed" | "erasure_week";
  anchor: Date;
  erasureAt: Date | null;
  /** On a closure that is a trial's end: the day the mail says the trial ended, instead of naming a subscription. */
  trialEnded?: Date | null;
}

/** Every kind this pass writes to the notice ledger. */
type PassNoticeKind = DueNotice["kind"] | "connect_reminder";

/** The notices a verdict owes RIGHT NOW — pure, so the truth table is a unit test. */
export function noticesDue(lc: AccessLifecycle, now: Date): DueNotice[] {
  const out: DueNotice[] = [];
  const at = (iso: string | null): Date | null => (iso === null ? null : new Date(iso));
  const trialEndsAt = at(lc.trialEndsAt);
  const closedAt = at(lc.closedAt);
  const erasureAt = at(lc.erasureAt);
  if (lc.state === "trialing" && trialEndsAt !== null) {
    const ahead = trialEndsAt.getTime() - now.getTime();
    if (ahead > 0 && ahead <= TRIAL_REMINDER_AHEAD_MS) {
      out.push({ kind: "trial_two_days", anchor: trialEndsAt, erasureAt: null });
    }
  }
  // An operator HOLD is not a departure. The closed notice sells re-subscription, which reopens
  // nothing while staff hold the account, so a suspended closure owes no mail and claims no row —
  // the hold is communicated by the operator. `erasureAt` is null while suspended (the port's own
  // contract), so the erasure notice below and the erasure itself cannot fire for one either.
  if (lc.state === "closed" && closedAt !== null && lc.closedReason !== "suspended") {
    // A NOTICE STATES ONLY A DATE THE ERASURE WILL KEEP. The epoch belt refuses a date it cannot
    // floor, so the same reading gates the mail: no erasure week, and no date in the closure. Nor
    // does a closure name a date already past.
    const stated = erasureAt !== null && erasureClearsEpoch(lc) ? erasureAt : null;
    const ahead = stated === null ? 0 : stated.getTime() - now.getTime();
    out.push({
      kind: "closed", anchor: closedAt, erasureAt: ahead > 0 ? stated : null,
      // The day the wall and the billing page name for it, so the mail says the same day they do.
      ...(lc.closedReason === "trial_ended" ? { trialEnded: closedAt } : {}),
    });
    // Owed past the date too: the erasure waits for it, and a late one names a date a week out.
    if (stated !== null && ahead <= ERASURE_REMINDER_AHEAD_MS) {
      out.push({
        kind: "erasure_week", anchor: stated,
        erasureAt: ahead > 0 ? stated : new Date(now.getTime() + ERASURE_REMINDER_AHEAD_MS),
      });
    }
  }
  return out;
}

/**
 * The connect reminder a verdict owes RIGHT NOW, anchored on the trial's start — pure, so the truth
 * table is a unit test. Due while trialing, a day or more after the start, more than two days before
 * the end, with no cancellation scheduled. A fact the program did not state is not due; whether the
 * account has a mailbox is the database's to say.
 */
export function connectReminderDue(
  lc: AccessLifecycle, trial: AccessTrial | undefined, now: Date,
): { anchor: Date } | null {
  if (lc.state !== "trialing" || trial?.cancelScheduled !== false) return null;
  const started = Date.parse(trial.startedAt ?? "");
  const ends = Date.parse(lc.trialEndsAt ?? "");
  if (!Number.isFinite(started) || !Number.isFinite(ends)) return null;
  const t = now.getTime();
  if (t - started < CONNECT_REMINDER_AFTER_MS || ends - t <= TRIAL_REMINDER_AHEAD_MS) return null;
  return { anchor: new Date(started) };
}

/**
 * The instant a retention erasure may count from, given when its erasure-week warning was
 * delivered: none without a delivery, the plane's date for a warning delivered by then, and a
 * week after the delivery for a late one, which is the date that mail named.
 */
export function erasureWarnedFrom(anchor: Date, deliveredAt: Date | null): Date | null {
  if (deliveredAt === null) return null;
  return deliveredAt.getTime() <= anchor.getTime()
    ? anchor : new Date(deliveredAt.getTime() + ERASURE_REMINDER_AHEAD_MS);
}

/** The program's stated lifecycle epoch as a positive instant, or why it is not one. */
export function readLifecycleEpoch(
  lc: AccessLifecycle,
): { ms: number } | { absent: "not_stated" | "unparseable" | "not_positive" } {
  if (lc.lifecycleEpoch == null) return { absent: "not_stated" };
  const ms = Date.parse(lc.lifecycleEpoch);
  if (!Number.isFinite(ms)) return { absent: "unparseable" };
  return ms > 0 ? { ms } : { absent: "not_positive" };
}

/**
 * Whether the erasure forecast is a day past the program's OWN epoch, the instant it floors
 * `erasureAt` on. Erasure is irreversible and does not rest on the other program keeping its
 * word, so the belt FAILS CLOSED: an epoch that is missing, null, unparseable or not a positive
 * instant clears nothing — a program that cannot state its floor (a rollback to a build without
 * one) may be answering a date derived from history.
 */
export function erasureClearsEpoch(lc: AccessLifecycle): boolean {
  const epoch = readLifecycleEpoch(lc);
  if ("absent" in epoch) return false;
  const erasureMs = lc.erasureAt === null ? Number.NaN : Date.parse(lc.erasureAt);
  return Number.isFinite(erasureMs) && erasureMs >= epoch.ms + ERASURE_SLACK_MS;
}

/**
 * Whether the verdict's erasure is DUE — `erasureAt` + a day of slack has passed. THE ONE POINT
 * that decides an erasure, so the suspended refusal lives here and nowhere else.
 *
 * An operator hold is never erased by this pass, whatever `erasureAt` says. The plane's contract
 * already keeps that field null while suspended, but erasure is irreversible and so does not rest
 * on the other program keeping its word: a suspended account carrying one is a drift between the
 * two, refused here and reported by the caller. The epoch belt above is the same argument about
 * the date itself.
 */
export function erasureDue(lc: AccessLifecycle, now: Date): boolean {
  if (lc.state !== "closed" || lc.erasureAt === null) return false;
  if (lc.closedReason === "suspended") return false;
  if (!erasureClearsEpoch(lc)) return false;
  return new Date(lc.erasureAt).getTime() + ERASURE_SLACK_MS <= now.getTime();
}

export async function runAccountLifecyclePass(
  walk: UnboundDb, deps: AccountLifecyclePassDeps,
): Promise<AccountLifecyclePassResult> {
  assertPassWalk(walk);
  const log = deps.log ?? silentLogger;
  const now = deps.now;
  const concurrency = deps.concurrency ?? 4;
  const clock = deps.clock ?? Date.now;
  const started = clock();
  const budgetMs = deps.budgetMs ?? ACCOUNT_LIFECYCLE_BUDGET_MS;
  const reminderSwitch = readConnectReminderSwitch(deps.connectReminder, deps.connectReminderSince);
  const result: AccountLifecyclePassResult = {
    accounts: 0,
    withLifecycle: 0,
    signupsExpired: 0,
    signupsWouldExpire: 0,
    sent: { trial_two_days: 0, closed: 0, erasure_week: 0, connect_reminder: 0 },
    connectReminder: {
      mode: reminderSwitch.mode,
      since: reminderSwitch.mode === "refused" ? null : (reminderSwitch.since?.toISOString() ?? null),
      owed: 0,
      owedSince: reminderSwitch.mode === "log" && reminderSwitch.since !== null ? 0 : null,
    },
    skipped: 0,
    unmailable: 0,
    erasureDue: [],
    faults: 0,
    next: null,
  };
  if (reminderSwitch.mode === "refused") {
    log.error("account_connect_reminder_refused", {
      since: reminderSwitch.why,
      reason: "TF_CONNECT_REMINDER is send but TF_CONNECT_REMINDER_SINCE is not an ISO instant with its zone, " +
        "so no trial is reminded; set it to the switch-on time, and only trials begun at or after it are",
    });
  }

  let epochAbsentSaid = false;
  // Keyset pages over the live accounts — the erased are out by the WHERE. `done` is the last id
  // whose chunk finished: a sweep stopped before a chunk answers it as `next`.
  let after: string | null = deps.after ?? null;
  let done: string | null = after;
  let chunks = 0;
  let offset = 0;
  for (;;) {
    const selected: { id: string }[] = deps.roster ? await deps.roster(200, offset) : await walk
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(
        isNull(accounts.erasedAt),
        exists(walk.select({ one: sql`1` }).from(users).where(eq(users.accountId, accounts.id))),
        ...(after !== null ? [gt(accounts.id, after)] : []),
      ))
      .orderBy(asc(accounts.id))
      .limit(200);
    if (selected.length === 0) break;
    offset += selected.length;
    const cursor = after;
    const page = deps.roster && cursor !== null ? selected.filter((row) => row.id > cursor) : selected;
    if (page.length === 0) continue;
    after = page[page.length - 1]!.id;

    for (let i = 0; i < page.length; i += concurrency) {
      // Never before the first chunk, so every sweep moves `next` forward.
      if (chunks > 0 && (clock() - started >= budgetMs || result.erasureDue.length >= ERASURE_DUE_PER_RUN)) {
        result.next = done;
        return result;
      }
      const chunk = page.slice(i, i + concurrency);
      done = chunk[chunk.length - 1]!.id;
      chunks += 1;
      await Promise.all(chunk.map(async ({ id }) => {
        const ofAccount = passContext(walk, id, { userId: null, now, requestId: `lifecycle:${id}` });
        try {
          if (deps.roster) {
            const [recipient] = await ofAccount.db.select({ id: users.id }).from(users)
              .innerJoin(accounts, eq(users.accountId, accounts.id))
              .where(and(eq(users.accountId, id), isNull(accounts.erasedAt))).limit(1);
            if (!recipient) return;
          }
          result.accounts += 1;
          // AN ANSWER OR NOTHING: a notice sent on a remembered verdict can tell somebody who
          // subscribed again that their account is closing. An unanswered read skips the account
          // whole, and the next pass asks again; what it owes is claimed then, once, by the PK.
          const verdict = await deps.port.accessOrFault(id);
          if (verdict === "fault") {
            result.faults += 1;
            log.warn("account_lifecycle_skipped_unanswered", {
              accountId: id,
              reason: "the entitlements program did not answer; no notice was sent and nothing " +
                "was erased, and the next run asks again",
            });
            return;
          }
          const lc = verdict.lifecycle;
          if (!lc) return; // an old plane, or no block — today's behaviour, nothing owed
          result.withLifecycle += 1;

          if (!verdict.ok && verdict.signupUncommitted && reminderSwitch.mode !== "refused") {
            // The expiry is the day's whole pass's alone; a pass for the mails leaves the signup as that one does, unmailed.
            if (deps.noticesOnly === true) return;
            const write = reminderSwitch.mode === "send";
            try {
              // Confirmation and expiry serialize on the same user row inside deleteAccount.
              if (await deleteAccount(ofAccount, {
                throttleKeys: deps.throttleKeys, drainsRefunds: true, unconfirmedSignup: { write, now: ofAccount.now() },
              })) {
                if (write) result.signupsExpired += 1;
                else result.signupsWouldExpire += 1;
                log.info(write ? "signup_expired" : "signup_would_expire", {});
              }
            } catch {
              result.faults += 1;
              log.error("signup_expiry_failed", {});
            }
            return;
          }

          for (const due of noticesDue(lc, now())) {
            await claimAndSend(ofAccount.db, deps, id, due, result, log);
          }
          const reminder = connectReminderDue(lc, verdict.trial, now());
          if (reminder) await remindToConnect(ofAccount.db, deps, id, reminder.anchor, reminderSwitch, result, log);

          // The refusal above is silent by itself, and a drift nobody sees is a drift nobody
          // fixes. Reported once per pass, never acted on — the hold stays a staff act.
          if (lc.closedReason === "suspended" && lc.erasureAt !== null) {
            log.warn("account_erasure_refused_suspended", {
              accountId: id,
              reason: "the plane sent an erasure date for an account it holds suspended, which " +
                "its own contract keeps null; the pass refuses the erasure and changes nothing",
            });
          }
          // An unreadable epoch is a fact about the program's answer, not about this account: it
          // closes every erasure, and is said once per pass.
          const epoch = readLifecycleEpoch(lc);
          if ("absent" in epoch) {
            if (!epochAbsentSaid) {
              epochAbsentSaid = true;
              log.warn("lifecycle_epoch_absent", {
                epoch: epoch.absent,
                reason: "the plane states no lifecycle epoch this side can read, so no erasure " +
                  "clears on this pass; nothing is erased until it states one",
              });
            }
          } else if (lc.state === "closed" && lc.erasureAt !== null && !erasureClearsEpoch(lc)) {
            log.warn("account_erasure_refused_before_epoch", {
              accountId: id, erasureAt: lc.erasureAt, lifecycleEpoch: lc.lifecycleEpoch ?? null,
              reason: "the erasure date is not a day past the plane's own lifecycle epoch, so " +
                "it was derived from history rather than floored; the pass refuses and changes " +
                "nothing",
            });
          }

          // DUE IS NAMED, NEVER ACTED ON HERE: the erasure runs in its own invocation, where one
          // large account's single transaction cannot cost the rest of the sweep its budget.
          // And never by a pass that is poked for the mails alone.
          if (deps.noticesOnly !== true && erasureDue(lc, now())) result.erasureDue.push(id);
        } catch (err) {
          result.faults += 1;
          log.error("account_lifecycle_account_failed", {
            accountId: id, err,
            reason: "this account's lifecycle step failed and is retried on the next run; " +
              "the pass continues with the remaining accounts",
          });
        }
      }));
    }
  }
  return result;
}

/** What the erasure door did for one account — a closed set, answered on the route. */
export type EraseOneOutcome =
  | "erased" | "accepted" | "already_erased" | "not_due" | "unanswered" | "reactivated" | "unwarned";

/**
 * THE ERASURE DOOR, one account per call: the program is asked AGAIN, past every cache, and only
 * its answer erases; the money is stopped first, exactly as `DELETE /account` does, and then
 * `deleteAccount` runs its ONE transaction. Idempotent by `accounts.erased_at`. A read the program
 * did not answer, or a verdict that no longer asks for erasure, changes nothing. Neither does an
 * erasure whose week's warning was never delivered, or was delivered late and its week has not
 * passed: the door FAILS CLOSED on the warning as the epoch belt does on the date.
 *
 * THE ID ASKED FOR SELECTS A ROW, AND ONLY THE ROW BINDS. `asked` came with the clock's poke: it is
 * used once, on the walk, to find the account's row. Everything after runs for that row's own id,
 * on a handle bound to it ({@link passContext}): the two reads here, the program's answer, the
 * erasure. An id no row answers binds nothing and is `not_due`.
 */
export async function eraseOneDueAccount(
  walk: UnboundDb, deps: Pick<AccountLifecyclePassDeps, "port" | "now" | "log" | "throttleKeys">, asked: string,
): Promise<EraseOneOutcome> {
  assertPassWalk(walk);
  const now = deps.now;
  const [named] = await walk.select({ id: accounts.id }).from(accounts)
    .where(eq(accounts.id, asked)).limit(1);
  if (!named) return "not_due";
  return eraseDueAccount(passContext(walk, named.id, { userId: null, now, requestId: randomUUID() }), deps);
}

/** The shared-secret route supplies its validated target UUID. */
export function eraseRequestedAccount(
  walk: UnboundDb, deps: Pick<AccountLifecyclePassDeps, "port" | "now" | "log" | "throttleKeys">, accountId: string,
): Promise<EraseOneOutcome> {
  return eraseDueAccount(passContext(walk, accountId.toLowerCase(), { userId: null, now: deps.now, requestId: randomUUID() }), deps);
}

/** Recheck eligibility and the delivered warning under the account before erasing it. */
async function eraseDueAccount(
  ctx: PassContext,
  deps: Pick<AccountLifecyclePassDeps, "port" | "log" | "throttleKeys">,
): Promise<EraseOneOutcome> {
  const { db, accountId, now } = ctx;
  const log = deps.log ?? silentLogger;
  const [row] = await db.select({ erasedAt: accounts.erasedAt, progress: accounts.erasureProgress }).from(accounts)
    .where(eq(accounts.id, accountId)).limit(1);
  if (!row) return "not_due";
  if (row.erasedAt !== null) return row.progress && !row.progress.complete ? "accepted" : "already_erased";
  const answer = await deps.port.accessOrFault(accountId);
  if (answer === "fault") {
    log.warn("account_erasure_skipped_unanswered", {
      accountId,
      reason: "the entitlements program did not answer at the erasure door; nothing " +
        "was released or erased, and the next run asks again",
    });
    return "unanswered";
  }
  const fresh = answer.lifecycle;
  if (!fresh || !erasureDue(fresh, now())) {
    log.info("account_erasure_skipped_reactivated", {
      accountId,
      reason: "the verdict read at the erasure door does not ask for erasure — the account " +
        "was reactivated, its retention moved, or it was never due; nothing was released or erased",
    });
    return fresh && fresh.state === "closed" ? "reactivated" : "not_due";
  }
  const anchor = new Date(fresh.erasureAt!);
  const [warning] = await db.select({ deliveredAt: accountLifecycleNotices.deliveredAt })
    .from(accountLifecycleNotices)
    .where(and(
      eq(accountLifecycleNotices.accountId, accountId),
      eq(accountLifecycleNotices.kind, "erasure_week"),
      eq(accountLifecycleNotices.anchor, anchor),
    ))
    .limit(1);
  const warnedFrom = erasureWarnedFrom(anchor, warning?.deliveredAt ?? null);
  if (warnedFrom === null) {
    log.error("account_erasure_held_unwarned", {
      accountId, kind: "erasure_week",
      reason: "the erasure is due but its week's warning was never delivered; nothing was released " +
        "or erased, and the pass sends the warning late, naming a date a week out",
    });
    return "unwarned";
  }
  if (warnedFrom.getTime() + ERASURE_SLACK_MS > now().getTime()) {
    log.warn("account_erasure_held_for_late_warning", {
      accountId, kind: "erasure_week",
      reason: "the week's warning went out late; the erasure waits for the date that mail named, " +
        "plus the day of slack",
    });
    return "unwarned";
  }
  if (await accountErasureNeedsBackground(ctx)) {
    const status = await acceptAccountErasure(ctx, { drainsRefunds: true, warnedFor: anchor });
    try {
      await releaseAcceptedErasure(ctx, (id) => deps.port.releaseAccount(id));
    } catch (err) {
      log.warn("account_erasure_release_record_failed", { accountId, err });
    }
    if (status === "accepted") log.info("account_lifecycle_erasure_accepted", { accountId });
    return status;
  }
  const outcome = await deps.port.releaseAccount(accountId).catch(() => "cancel_failed" as const);
  // This pass runs only against an entitlements program, so a refund drain runs beside it.
  await deleteAccount(ctx, { throttleKeys: deps.throttleKeys, drainsRefunds: true, warnedFor: anchor, billingOutcome: outcome });
  log.info("account_lifecycle_erased", {
    accountId, subscription: outcome,
    reason: "the retention period ended a day ago or more; the account's data is " +
      "erased through the same path DELETE /account runs, and the mailbox is untouched",
  });
  return "erased";
}

/** Any mailbox row, a removed one included: only an account deletion removes one. */
async function anyMailboxRow(db: Db, accountId: string): Promise<boolean> {
  return (await db.select({ id: mailboxes.id }).from(mailboxes)
    .where(eq(mailboxes.accountId, accountId)).limit(1)).length > 0;
}

/** The notice row (account, kind, anchor) while it is not delivered. */
const undeliveredNotice = (accountId: string, kind: PassNoticeKind, anchor: Date) => and(
  eq(accountLifecycleNotices.accountId, accountId),
  eq(accountLifecycleNotices.kind, kind),
  eq(accountLifecycleNotices.anchor, anchor),
  isNull(accountLifecycleNotices.deliveredAt),
);

/** Claim one notice by its PK: a new row, or an undelivered one whose claim is stale. */
async function claimNotice(db: Db, accountId: string, kind: PassNoticeKind, anchor: Date, now: Date): Promise<boolean> {
  const claimed = await bridgeTx(db).insert(accountLifecycleNotices)
    .values({ accountId, kind, anchor, sentAt: now })
    .onConflictDoUpdate({
      target: [accountLifecycleNotices.accountId, accountLifecycleNotices.kind, accountLifecycleNotices.anchor],
      set: { sentAt: now },
      // A delivered row is never touched again: it is the record an erasure keeps.
      setWhere: and(isNull(accountLifecycleNotices.deliveredAt),
        lt(accountLifecycleNotices.sentAt, new Date(now.getTime() - NOTICE_CLAIM_STALE_MS))),
    })
    .returning({ accountId: accountLifecycleNotices.accountId });
  return claimed.length > 0; // none: delivered, or claimed by a pass within the hour
}

/**
 * Send a claimed notice to every user of the account, then settle the claim: handed back on a FAILED
 * send so the next run retries, left undelivered when nobody was sent it (claimed again once stale),
 * and stamped delivered once the provider took it.
 */
async function sendClaimed(
  db: Db, deps: AccountLifecyclePassDeps, accountId: string, kind: PassNoticeKind, anchor: Date,
  result: AccountLifecyclePassResult, log: Logger,
  send: (to: string, locale: "en" | "de") => Promise<{ status: "sent" | "skipped" | "failed" }>,
): Promise<void> {
  const recipients = await db.select({ email: users.email }).from(users)
    .where(eq(users.accountId, accountId));
  const [settings] = await db.select({ locale: accountSettings.locale }).from(accountSettings)
    .where(eq(accountSettings.accountId, accountId)).limit(1);
  const locale: "en" | "de" = settings?.locale === "de" ? "de" : "en";

  let anyFailed = false;
  let anySent = false;
  for (const r of recipients) {
    const sent = await send(r.email, locale);
    if (sent.status === "failed") anyFailed = true;
    if (sent.status === "sent") anySent = true;
  }
  const undelivered = undeliveredNotice(accountId, kind, anchor);
  if (anyFailed) {
    // The claim is handed back so the next run retries; the mailer's own idempotency
    // key (recipient, kind, anchor) keeps a half-delivered account from double-mailing.
    checkBackgroundWrite("lifecycle_notice", await bridgeTx(db).delete(accountLifecycleNotices).where(undelivered).returning({ one: sql`1` }), 1, log);
    result.faults += 1;
    log.error("account_lifecycle_notice_send_failed", {
      accountId, kind,
      reason: "the notice's claim was handed back; the next run sends it again",
    });
    return;
  }
  if (!anySent) {
    result.skipped += 1;
    log.warn("account_lifecycle_notice_skipped", {
      accountId, kind,
      reason: "no recipient was sent the notice (the mail limiter, an invalid address, or no user " +
        "left); it is not delivered, and a pass an hour on or later sends it again",
    });
    return;
  }
  if (!checkBackgroundWrite("lifecycle_notice", await bridgeTx(db).update(accountLifecycleNotices).set({ deliveredAt: deps.now() }).where(undelivered).returning({ one: sql`1` }), 1, log)) {
    result.faults += 1;
    return;
  }
  result.sent[kind] += 1;
}

/** Claim one lifecycle notice by its PK, send it, and settle the claim ({@link sendClaimed}). */
async function claimAndSend(
  db: Db, deps: AccountLifecyclePassDeps, accountId: string, due: DueNotice,
  result: AccountLifecyclePassResult, log: Logger,
): Promise<void> {
  const mail = deps.mail;
  if (mail === null) {
    result.unmailable += 1;
    return;
  }
  if (!(await claimNotice(db, accountId, due.kind, due.anchor, deps.now()))) return;
  // Read at send time: only an account deletion removes a mailbox row, so none means never connected.
  const noMailbox = !(await anyMailboxRow(db, accountId));
  await sendClaimed(db, deps, accountId, due.kind, due.anchor, result, log, (to, locale) =>
    mail.sendLifecycleNotice(
      { db, now: deps.now },
      {
        to, kind: due.kind, locale, anchor: due.anchor, erasureAt: due.erasureAt, noMailbox,
        ...(due.trialEnded ? { trialEnded: due.trialEnded } : {}),
      },
    ));
}

/**
 * Remind once per account with unfinished setup and no mailbox. Send mode reminds
 * only a trial begun at or after its cutoff: one begun before the switch-on is never claimed.
 */
async function remindToConnect(
  db: Db, deps: AccountLifecyclePassDeps, accountId: string, anchor: Date, sw: ConnectReminderSwitch,
  result: AccountLifecyclePassResult, log: Logger,
): Promise<void> {
  if (sw.mode === "refused" || (sw.mode === "send" && !fromCutoff(anchor, sw.since))) return;
  if (await anyMailboxRow(db, accountId)) return;
  const [finished] = await db.select({ accountId: accountSettings.accountId }).from(accountSettings)
    .where(and(eq(accountSettings.accountId, accountId), isNotNull(accountSettings.onboardingCompletedAt)))
    .limit(1);
  if (finished) return;
  if (sw.mode === "log") {
    result.connectReminder.owed += 1;
    if (sw.since !== null && fromCutoff(anchor, sw.since)) {
      result.connectReminder.owedSince = (result.connectReminder.owedSince ?? 0) + 1;
    }
    log.info("account_connect_reminder_would_send", {
      accountId, startedAt: anchor.toISOString(),
      reason: "a trial a day old with no mailbox is owed the connect reminder; TF_CONNECT_REMINDER is " +
        "not send, so nothing was claimed or sent",
    });
    return;
  }
  const mail = deps.mail;
  const sendReminder = mail?.sendConnectReminder?.bind(mail);
  if (!sendReminder) {
    result.unmailable += 1;
    return;
  }
  // Serialize different reported starts for the same account. Retry stale claims on their original anchor.
  const first = await bridgeTx(db).transaction(async (tx) => {
    const [account] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.id, accountId), isNull(accounts.erasedAt)))
      .for("update");
    if (!account) return null;
    const [prior] = await tx
      .select({ anchor: accountLifecycleNotices.anchor })
      .from(accountLifecycleNotices)
      .where(
        and(
          eq(accountLifecycleNotices.accountId, accountId),
          eq(accountLifecycleNotices.kind, "connect_reminder"),
        ),
      )
      .orderBy(asc(accountLifecycleNotices.sentAt))
      .limit(1);
    const start = prior?.anchor ?? anchor;
    return (await claimNotice(bridgeDb(tx), accountId, "connect_reminder", start, deps.now())) ? start : null;
  });
  if (!first) return;
  result.connectReminder.owed += 1;
  await sendClaimed(db, deps, accountId, "connect_reminder", first, result, log, (to, locale) =>
    sendReminder({ db, now: deps.now }, { to, locale, anchor: first }),
  );
}
