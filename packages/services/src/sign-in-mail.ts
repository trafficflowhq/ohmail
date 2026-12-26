import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { accounts, accountSettings, mailboxes, users, type Tx } from "@trafficflow/db";
import {
  accountClosures, mailboxSignInRefusals as refusals, refusedForAnHour, SIGN_IN_REFUSAL_KEPT_MS, standingRefusals,
  tendRefusedSignIns,
} from "@trafficflow/db/cloud";
import type { Logger } from "@trafficflow/core";
import { bridgeTx, type Db } from "./context.js";
import type { MailContext } from "./mail/index.js";
import { readMailSwitch, type MailSwitch } from "./mail-switch.js";
import { ACCOUNT_MAILBOXES_MAX_READ } from "./read-bounds.js";

/**
 * THE MAIL ABOUT A REFUSED MAILBOX SIGN-IN (cloud 0114): one mail once a mailbox's provider refused two tries an hour
 * apart, one reminder three days on. The lifecycle pass calls it for each account the entitlements program calls
 * open. What was refused and what was told stand per mailbox in `mailbox_sign_in_refusals`, and each mail is marked
 * there BEFORE it goes out: a mail whose answer is lost counts as sent, because one missing mail is made good by the
 * reminder and a second copy by nothing. The start date is a setting of its own: a refusal that began at or after it
 * is mailed, one that began before it never is.
 */

/** The least time between two such mails to one account, and so when the reminder is due. */
export const SIGN_IN_MAIL_GAP_MS = SIGN_IN_REFUSAL_KEPT_MS;
/** Accounts one invocation of the pass mails at most, not one whole sweep: a continuation counts anew. The rest wait for the next. */
export const SIGN_IN_MAILS_PER_RUN = 25;

/** The reminder names only mailboxes that were named before; any other mail is a first one. */
export type SignInMailKind = "sign_in_refused" | "sign_in_reminder";

/** A refusal that stands, and what its person was told of it. */
export interface StandingRefusal {
  readonly id: string;
  readonly address: string;
  /** The preset it was connected with (`mailboxes.provider`). */
  readonly provider: string;
  /** It signs in with a stored password, not by its provider's consent. */
  readonly byPassword: boolean;
  /** When its provider first and last refused a try, each at the try's own time. */
  readonly firstRefusedAt: Date;
  readonly lastRefusedAt: Date;
  readonly mailedAt: Date | null;
  readonly remindedAt: Date | null;
}

/** The refusal itself, not its mailbox: one that began anew is another, and nobody was told of it. */
const refusalOf = (m: StandingRefusal): string => `${m.id} ${m.firstRefusedAt.getTime()}`;

/** Refused for the first time at the start date or after it. */
const from = (since: Date) => (m: StandingRefusal): boolean => m.firstRefusedAt >= since;

/** The mailboxes to name right now: each once when it is due, and once more in a reminder. None while a mail is younger than the gap. */
export function signInMailDue(
  standing: readonly StandingRefusal[], lastMailAt: Date | null, now: Date, since: Date,
): StandingRefusal[] {
  if (lastMailAt !== null && now.getTime() - lastMailAt.getTime() < SIGN_IN_MAIL_GAP_MS) return [];
  return standing.filter((m) => from(since)(m) && refusedForAnHour(m) && m.remindedAt === null);
}

export const signInMailKind = (named: ReadonlyArray<Pick<StandingRefusal, "mailedAt">>): SignInMailKind =>
  named.every((m) => m.mailedAt !== null) ? "sign_in_reminder" : "sign_in_refused";

/** `TF_SIGN_IN_MAIL`: `off` mails nobody, `log` counts what `send` would mail and marks nothing, `send` mails. */
export type SignInMailMode = "off" | "log" | "send";
export type SignInMailSwitch =
  | { mode: "off" }
  | { mode: "log" | "send"; since: Date }
  | Extract<MailSwitch, { mode: "refused" }>;

/**
 * The switch from the host's two values: off unless it says a word it knows, and refused beside a start date that
 * is missing or no instant. The count is refused with it, so that it always shows what `send` would do.
 */
export function readSignInMailSwitch(mode: SignInMailMode | undefined, since: string | null | undefined): SignInMailSwitch {
  if (mode !== "log" && mode !== "send") return { mode: "off" };
  const sw = readMailSwitch("send", since);
  return sw.mode === "send" ? { mode, since: sw.since } : (sw as Extract<MailSwitch, { mode: "refused" }>);
}

/** What the mail says of the account's refused mailboxes; the mail service words it. */
export interface SignInRefusedMail {
  to: string;
  locale: "en" | "de";
  kind: SignInMailKind;
  /** When this mail was marked: no other mail to the account has the same instant. */
  markedAt: Date;
  mailboxes: ReadonlyArray<Pick<StandingRefusal, "id" | "address" | "provider" | "byPassword"> & {
    /** When its refusal began. */
    since: Date;
  }>;
}

/** The one method this needs of `MailService`, structural for the lifecycle pass's reason. */
export interface SignInRefusedMailer {
  /** `refused`: the provider said no and took nothing. A failure without it may have been taken. */
  sendSignInRefused?(
    ctx: MailContext, input: SignInRefusedMail,
  ): Promise<{ status: "sent" | "skipped" | "failed"; refused?: boolean }>;
}

export interface SignInMailTally {
  mode: SignInMailSwitch["mode"];
  since: string | null;
  /** Accounts owed a mail (`log`) or mailed (`send`), and the mailboxes those mails name. */
  owed: number;
  mailboxes: number;
  /** Mailboxes left out because their refusal began before the start date. */
  older: number;
  /** Marked, and nothing was refused any more right before the send: the marks were taken back. */
  mended: number;
  /** Owed, and nobody of the account has a confirmed address: nothing marked. */
  unconfirmed: number;
  /** First mails and reminders that a provider took. */
  sent: number;
  reminded: number;
}

export const signInMailTally = (sw: SignInMailSwitch): SignInMailTally => ({
  mode: sw.mode, since: "since" in sw ? sw.since.toISOString() : null,
  owed: 0, mailboxes: 0, older: 0, mended: 0, unconfirmed: 0, sent: 0, reminded: 0,
});

/** The refusals that stand, the earliest first, and when the account was last mailed about any it still remembers. */
async function factsOf(tx: Tx, accountId: string): Promise<{ standing: StandingRefusal[]; lastMailAt: Date | null }> {
  const standing = await tx.select({
    id: mailboxes.id, address: mailboxes.address, provider: mailboxes.provider, authKind: mailboxes.authKind,
    firstRefusedAt: refusals.firstRefusedAt, lastRefusedAt: refusals.lastRefusedAt,
    mailedAt: refusals.mailedAt, remindedAt: refusals.remindedAt,
  }).from(refusals).innerJoin(mailboxes, eq(mailboxes.id, refusals.mailboxId))
    .where(and(eq(refusals.accountId, accountId), eq(mailboxes.accountId, accountId), standingRefusals()))
    .orderBy(asc(refusals.firstRefusedAt), asc(mailboxes.id)).limit(ACCOUNT_MAILBOXES_MAX_READ);
  if (standing.length === 0) return { standing: [], lastMailAt: null };
  // Every refusal the account remembers counts here, an ended one too: it was mailed about all the same.
  const mails = await tx.select({ mailedAt: refusals.mailedAt, remindedAt: refusals.remindedAt }).from(refusals)
    .where(and(eq(refusals.accountId, accountId), isNotNull(refusals.mailedAt)));
  const last = Math.max(0, ...mails.flatMap((m) => [m.mailedAt, m.remindedAt]).map((at) => at?.getTime() ?? 0));
  return {
    standing: standing.map(({ authKind, ...m }) => ({ ...m, byPassword: authKind !== "oauth" })),
    lastMailAt: last === 0 ? null : new Date(last),
  };
}

/** Open to a mail: not erased, and not closed by staff. */
async function mayBeMailed(tx: Tx, accountId: string, lock: boolean): Promise<boolean> {
  const live = tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.id, accountId), isNull(accounts.erasedAt)));
  if ((await (lock ? live.for("update") : live)).length === 0) return false;
  return (await tx.select({ id: accountClosures.accountId }).from(accountClosures)
    .where(eq(accountClosures.accountId, accountId)).limit(1)).length === 0;
}

const confirmed = (accountId: string) => and(eq(users.accountId, accountId), isNotNull(users.emailVerifiedAt));
const rowsOf = (accountId: string, some: readonly StandingRefusal[]) =>
  and(eq(refusals.accountId, accountId), inArray(refusals.mailboxId, some.map((m) => m.id)));

/**
 * Mark what is due, judged again on rows read under the account's lock: a second host waits here, then finds this
 * one's marks. Each mailbox is marked by itself, as named or as reminded of. Empty when nothing is owed any more.
 */
async function mark(db: Db, accountId: string, since: Date, now: Date): Promise<StandingRefusal[]> {
  return bridgeTx(db).transaction(async (tx) => {
    if (!(await mayBeMailed(tx, accountId, true))) return [];
    const { standing, lastMailAt } = await factsOf(tx, accountId);
    const due = signInMailDue(standing, lastMailAt, now, since);
    const [firsts, again] = [due.filter((m) => m.mailedAt === null), due.filter((m) => m.mailedAt !== null)];
    if (firsts.length > 0) await tx.update(refusals).set({ mailedAt: now }).where(and(rowsOf(accountId, firsts), isNull(refusals.endedAt)));
    if (again.length > 0) await tx.update(refusals).set({ remindedAt: now }).where(and(rowsOf(accountId, again), isNull(refusals.endedAt)));
    return due;
  });
}

/** Take back the marks of `named`, which their instant tells from any other refusal's: that mail reached nobody for certain. */
async function unmark(db: Db, accountId: string, named: readonly StandingRefusal[], now: Date): Promise<void> {
  const [firsts, again] = [named.filter((m) => m.mailedAt === null), named.filter((m) => m.mailedAt !== null)];
  await bridgeTx(db).transaction(async (tx) => {
    if (firsts.length > 0) await tx.update(refusals).set({ mailedAt: null }).where(and(rowsOf(accountId, firsts), eq(refusals.mailedAt, now)));
    if (again.length > 0) await tx.update(refusals).set({ remindedAt: null }).where(and(rowsOf(accountId, again), eq(refusals.remindedAt, now)));
  });
}

/** Which of these refusals stand right now, in an account that may be mailed: read before every send, not once for all. */
async function stillRefused(tx: Tx, accountId: string, marked: readonly StandingRefusal[]): Promise<StandingRefusal[]> {
  if (marked.length === 0 || !(await mayBeMailed(tx, accountId, false))) return [];
  const standing = new Set((await factsOf(tx, accountId)).standing.map(refusalOf));
  return marked.filter((m) => standing.has(refusalOf(m)));
}

/** One account's step of the lifecycle pass. The caller has the program's word that the account is open. */
export async function mailRefusedSignIns(
  db: Db, deps: { mail: SignInRefusedMailer | null; now: () => Date }, accountId: string, sw: SignInMailSwitch,
  tally: SignInMailTally, result: { skipped: number; faults: number; unmailable: number }, log: Logger,
): Promise<void> {
  const tx = bridgeTx(db);
  // Under every switch: the operators' alert reads the same rows, and an ended refusal is forgotten in time.
  await tendRefusedSignIns(tx, accountId, deps.now());
  if (sw.mode === "off" || sw.mode === "refused") return;
  const { standing, lastMailAt } = await factsOf(tx, accountId);
  tally.older += standing.length - standing.filter(from(sw.since)).length;
  const seen = signInMailDue(standing, lastMailAt, deps.now(), sw.since);
  if (seen.length === 0 || !(await mayBeMailed(tx, accountId, false))) return;
  const recipients = await tx.select({ email: users.email }).from(users).where(confirmed(accountId));
  if (recipients.length === 0) { tally.unconfirmed += 1; return; }
  if (sw.mode === "log") {
    tally.owed += 1;
    tally.mailboxes += seen.length;
    log.info("sign_in_mail_would_send", {
      accountId, kind: signInMailKind(seen), mailboxes: seen.length, since: seen[0]!.firstRefusedAt.toISOString(),
      reason: "a mailbox sign-in refused for an hour is owed a mail; TF_SIGN_IN_MAIL is log, so nothing was marked or sent",
    });
    return;
  }
  const send = deps.mail?.sendSignInRefused?.bind(deps.mail);
  if (!send) { result.unmailable += 1; return; }
  if (tally.owed >= SIGN_IN_MAILS_PER_RUN) return;
  // Counted before the mark: accounts of one chunk run side by side, and the bound holds over them.
  tally.owed += 1;
  const now = deps.now();
  const marked = await mark(db, accountId, sw.since, now);
  const named = await stillRefused(tx, accountId, marked);
  const mended = marked.filter((m) => !named.includes(m));
  if (mended.length > 0) await unmark(db, accountId, mended, now);
  if (named.length === 0) {
    tally.owed -= 1;
    if (mended.length > 0) tally.mended += 1;
    return;
  }
  tally.mailboxes += named.length;
  const [settings] = await tx.select({ locale: accountSettings.locale }).from(accountSettings)
    .where(eq(accountSettings.accountId, accountId)).limit(1);
  const kind = signInMailKind(named);
  const answers = { sent: 0, refused: 0, unknown: 0 };
  let toldOf = named;
  for (const [index, { email }] of recipients.entries()) {
    // A send takes its time: before each further one the account is still open and the mailbox still refused.
    if (index > 0) toldOf = await stillRefused(tx, accountId, toldOf);
    if (toldOf.length === 0) break;
    const said = await send({ db, now: deps.now }, {
      to: email, locale: settings?.locale === "de" ? "de" : "en", kind, markedAt: now,
      mailboxes: toldOf.map((m) => ({
        id: m.id, address: m.address, provider: m.provider, byPassword: m.byPassword, since: m.firstRefusedAt,
      })),
    });
    if (said.status === "sent") answers.sent += 1;
    else if (said.status === "failed") answers[said.refused === true ? "refused" : "unknown"] += 1;
  }
  if (answers.refused > 0 || answers.unknown > 0) result.faults += 1;
  if (answers.sent > 0) {
    if (kind === "sign_in_reminder") tally.reminded += 1;
    else tally.sent += 1;
    return;
  }
  if (answers.unknown > 0) {
    log.error("sign_in_mail_unanswered", {
      accountId, kind, reason: "nobody knows whether the mail's provider took it, so it counts as sent; the reminder follows in three days",
    });
  } else if (answers.refused > 0) {
    await unmark(db, accountId, named, now);
    log.error("sign_in_mail_refused_by_provider", {
      accountId, kind, reason: "the mail's provider refused it for every recipient, so its marks were taken back; the next run sends it again",
    });
  } else {
    result.skipped += 1;
    log.warn("sign_in_mail_skipped", {
      accountId, kind, reason: "no recipient was sent the mail (the mail limiter or an invalid address); it counts as sent, and the reminder follows in three days",
    });
  }
}
