import { sql, type SQL } from "drizzle-orm";
import { DEFAULT_DORMANCY_DAYS, LEGACY_NEWS_FOLDER, SCREENING_AUTH_VERDICTS, type ScreeningScope } from "@trafficflow/core/mail";
import { bridgeTx, type ServiceContext } from "./context.js";
import { dialect, type Dialect } from "@trafficflow/db/dialect";
import {
  activeSenderExpr, activeSenderMessageSql, anyOf, cutlineArms, CUTLINE_SPAM_FOLDER, cutlineInstant, destinationIsDecisionSql, heldArrivedInsideSql, heldClaimWaitsSql, hasScreenerReview, perMailboxSql,
  notGoneSql, readGoneMailboxIds, resolveCutline, ruleMatchKeySql, senderHasHeldClaimSql, senderIsDecidedSql, senderIsOwnSql, type CutlineSet,
  type ResolvedCutline,
} from "@trafficflow/db";
import { cutlinesOf, type EffectiveScreeningWindow } from "./screening-window.js";

/**
 * The cutline, server-side — how many senders are still owed a decision. The client computes this
 * over its own mirror; this asks the database, for callers with no mirror. Two implementations of
 * one rule, so `consent-cutline.pg.test.ts` runs both over the same rows and requires the same
 * answer. A DECISION is an enabled rule naming the sender or their domain whose destination is
 * not the Screener itself: a rule pointing AT the Screener is the absence of a decision, and
 * reading it as one would exempt that sender for ever. The window is measured from `now` until
 * the account has a `screening_baseline_at` (mail 0056), that instant afterwards — see {@link
 * CutlineOptions.baselineAt}.
 */

/**
 * Days of quiet before a sender stops being asked about. MUST equal the client engine's
 * `DEFAULT_DORMANCY_DAYS`; the parity test pins the two together.
 *
 * RE-EXPORTED from core rather than declared here. It used to be a second literal `60`, and the
 * worker's router cutoff (mail 0056) would have made it a third — in a package that cannot import
 * this one. Core is the only place all three consumers can reach, so the number lives there and
 * this name goes on pointing at it; every existing importer is unaffected, and the parity test
 * still pins the client engine's independent copy against it.
 */
export { DEFAULT_DORMANCY_DAYS };
export type { ScreeningScope };

/** Folders the product presents. A Sent folder, or any of the user's own, is not one of them. */
const PRESENTED_FOLDERS = [
  "INBOX", "ohmail/Screener", "ohmail/News", "ohmail/Receipts", "ohmail/Screened", "ohmail/Quarantine",
  // The News pile's pre-0.22 spelling: activity in rows filed before the rename still counts.
  LEGACY_NEWS_FOLDER,
];

/**
 * The two folders a message can sit in without any decision behind it. MUST equal the client
 * engine's `UNDECIDED_RESIDENCES` — the half this file lacked: `inbound` admitted all six
 * presented folders, so a sender whose only mail is in Reads, Receipts, Screened or Quarantine
 * counted as owed a decision (measured: three active undecided senders here, one on the client).
 * An explicit placement is itself an answer. NOT simply `AND fs.desired_folder IN (…)` on
 * `inbound` — that would restrict the ACTIVITY test too: `senderActivity` runs over every
 * presented folder, so a sender with old mail at the gate and unread mail in Reads is ACTIVE. The
 * hold itself still needs activity of its own to appear in the queue.
 */
const UNDECIDED_RESIDENCES = ["INBOX", "ohmail/Screener"];

export interface CutlineCounts {
  /**
   * Senders with a decision behind them, whichever way it went. Counted over every presented
   * folder — a decision is a rule, and a rule is true of a sender wherever their mail sits.
   */
  decidedSenders: number;
  /**
   * No decision, mail still in an undecided residence, and either unread mail or something
   * recent. These are the queue.
   */
  activeUndecidedSenders: number;
  /**
   * No decision, mail still in an undecided residence, nothing recent. They wait in History and
   * are never asked about.
   */
  dormantUndecidedSenders: number;
}

export interface CutlineOptions {
  /** Days. Defaults to {@link DEFAULT_DORMANCY_DAYS}. */
  dormancyDays?: number;
  /**
   * When this account finished screening its backlog (`account_settings.screening_baseline_at`,
   * mail 0056), or `null`/absent for an account that has never decided anything. The client
   * engine's `ConsentOptions.baselineAt` carries the whole argument — the resurrection it stops,
   * and why the narrowing is gated on the baseline being PRESENT rather than folded into a `??
   * now()` default. Both files implement one rule and `consent-cutline.pg.test.ts` runs them over
   * the same rows; this is the SQL half and nothing about it may be reasoned about separately.
   * `null`/absent means cutoff `now - dormancyDays` with unread outranking age — byte-identical
   * counts to before the field existed.
   */
  baselineAt?: Date | null;
  /**
   * SCREENING SCOPE — `account_settings.screening_scope` (mail 0083). Absent ⇒ `'window'` ⇒
   * byte-identical counts to before this field existed.
   *
   * `'all_time'` means the person asked for everything to be screened, so NOTHING is dormant:
   * every undecided sender is active-undecided and the History pile has nobody in it who was
   * never asked about. It is a MODE and not a window value — `dormancyDays` is bounded 1-365, so
   * no number in it can say this — and it is implemented in BOTH cutline implementations plus
   * `resolveScreeningCutoff`, pinned together by `consent-cutline.pg.test.ts`.
   */
  scope?: ScreeningScope | string | null;
  /**
   * EACH MAILBOX'S WINDOW ({@link effectiveScreeningWindows}, RULING-026). When given it decides
   * the cutline per mailbox and the three account fields above are not read: a reader's own row is
   * inert on a mailbox it does not organize.
   */
  windows?: ReadonlyMap<string, EffectiveScreeningWindow>;
}

/**
 * One pass over the account's senders.
 *
 * Mail the USER wrote is excluded by address rather than by folder name: a Sent folder is called
 * a dozen different things, and counting the user as one of their own correspondents would make
 * every account permanently active.
 */
export async function cutlineCounts(
  ctx: ServiceContext, opts: CutlineOptions = {},
): Promise<CutlineCounts> {
  /* THE RESOLUTION AND THE ACTIVE TEST BOTH COME FROM `@trafficflow/db#screener-cutline`.
   *
   * They were spelled here, and only here, which is how `GET /screener` came to list every sender
   * whose mail sits in the Screener folder while this function counted the ones still worth a
   * decision — an order of magnitude apart on a mailbox with years of history. The rule now has
   * one implementation and three readers: this count, the queue's page, the auto-suggest set. */
  const set: CutlineSet = opts.windows !== undefined ? cutlinesOf(opts.windows, ctx.now()) : resolveCutline({
    baselineAt: opts.baselineAt ?? null,
    dormancyDays: opts.dormancyDays ?? null,
    scope: opts.scope ?? null,
    now: ctx.now(),
  });
  const split = cutlineArms(set);
  /* ONE CUTLINE: the statement as it always was. SEVERAL: one group per (sender, mailbox), each
     weighed by its mailbox's cutline, then one row per sender — active in ANY mailbox. */
  const resolved: ResolvedCutline = "one" in split ? split.one : (split.arms[0]?.[1] ?? resolveCutline({ now: ctx.now(), scope: "all_time" }));
  const perMailbox = "arms" in split ? split.arms : null;
  const baselined = resolved.baselined;
  /**
   * ALL TIME ⇒ NO DORMANCY (mail 0083). See {@link CutlineOptions.scope}.
   *
   * Expressed as the ACTIVITY predicate rather than by moving the cutoff, and the difference is
   * not cosmetic: a cutoff pushed to epoch 0 would still be a date comparison, so a row carrying
   * no instant at all would still read as dormant. Under this mode a sender with mail in an
   * undecided residence is active BECAUSE they have undecided mail, full stop, and nothing about
   * a header decides it. The client engine's `cutlineFor` answers `allTime` for the same reason —
   * its `-Infinity` cutoff was a date comparison, and it retired undated mail the server kept.
   */
  const allTime = resolved.allTime;
  const folders = sql`(${sql.join(PRESENTED_FOLDERS.map((f) => sql`${f}`), sql`, `)})`;
  const undecidedResidences = sql`(${sql.join(UNDECIDED_RESIDENCES.map((f) => sql`${f}`), sql`, `)})`;

  /**
   * Four constructs here spell differently on the two stores, and three were invisible to the
   * construct census until this file was read: `bool_or`, `position(x IN y)` and `substring(x
   * FROM n)` are SQL SYNTAX whose separator is a keyword, so no list of function names could
   * match them. `bool_or` needs no dialect member — `max(case when … then 1 else 0 end) = 1` is
   * the same question in a spelling both stores accept, and a member for something already
   * expressible on both would be a third dialect nobody tests. The other two do: the server's
   * take keywords where this store takes commas, and `strpos` reverses the argument order.
   */
  const d = dialect(ctx.db);
  // `anyOf`, the ACTIVE test and the INSTANT come from `@trafficflow/db#screener-cutline`, which
  // owns the rule for all three readers. They were closures here while this was the only one.
  const at = cutlineInstant({ date: sql`m.date`, arrivedAt: sql`m.created_at` });
  // A letter in Spam makes nobody active (`CUTLINE_ACTIVITY_FOLDERS`): the three activity terms
  // read every other presented folder, while the row still counts its sender as decided or not.
  const counts = sql`fs.desired_folder <> ${CUTLINE_SPAM_FOLDER}`;
  const inWindow = (c: ResolvedCutline): SQL => sql`${counts} and m.unread and ${at} is not null and ${at} >= ${d.ts(c.cutoff)}`;
  const anyUnreadInWindow = perMailbox === null ? anyOf(inWindow(resolved))
    : anyOf(perMailboxSql(d, perMailbox, sql`m.mailbox_id`, inWindow));
  const letterActive = activeSenderMessageSql(d, set, {
    at, unread: sql`m.unread`, mailboxId: sql`m.mailbox_id`,
  });
  const activeOf = (c: ResolvedCutline): SQL => activeSenderExpr(d, c, {
    anyUnread: sql`i.any_unread`,
    anyUnreadInWindow: sql`i.any_unread_in_window`,
    newest: sql`i.newest`,
  });
  const active = perMailbox === null ? activeOf(resolved) : perMailboxSql(d, perMailbox, sql`i.mbx`, activeOf);
  // A removed mailbox's mail asks nothing (`ScreenerPage.gone`): the counts read the account without it.
  const gone = await readGoneMailboxIds(bridgeTx(ctx.db), ctx.accountId);
  const live = notGoneSql(d, sql`m.mailbox_id`, gone);
  const liveRows = live === undefined ? sql`` : sql` and ${live}`;
  const rows = await d.exec(ctx.db, sql`
    with
    -- The destination test comes from destinationIsDecisionSql, never a local comparison: this
    -- file spelled one itself, so it read a DENY rule as a decision while the queue page did not,
    -- and the same sender was first-time waiting on one screen and already decided on the other
    -- (the 2026-09-16 ruling). One expression now, three readers.
    decided_sender as (
      select ${ruleMatchKeySql(sql`match`)} m from rules
       where account_id = ${d.castUuid(ctx.accountId)} and enabled
         and kind = 'sender' and ${destinationIsDecisionSql(sql`destination`)}
    ),
    decided_domain as (
      select ${ruleMatchKeySql(sql`match`)} m from rules
       where account_id = ${d.castUuid(ctx.accountId)} and enabled
         and kind = 'domain' and ${destinationIsDecisionSql(sql`destination`)}
    ),
    inbound as (
      select lower(m.from_address) addr,${perMailbox === null ? sql`` : sql` m.mailbox_id mbx,`}
             ${anyOf(sql`${counts} and m.unread`)} any_unread,
             -- The BASELINED unread term: unread AND inside the window, weighed by cutlineInstant
             -- -- the Date header, else the arrival -- so a message the sender left undated is
             -- dated by the moment the mailbox recorded it and not read as pre-cutline. The null
             -- test stays for the shared expression's own reason. (NO BACKTICKS anywhere in this
             -- template literal: one of them ends the tagged template and the file stops
             -- compiling, with the error pointing at a line some distance away.)
             ${anyUnreadInWindow}
               as any_unread_in_window,
             max(case when ${counts} then ${at} end) newest,
             -- Does this sender have ANY mail still sitting where no decision has been made?
             -- Activity is measured over the presented folders but Spam (above); membership in the
             -- undecided counts is not. See UNDECIDED_RESIDENCES.
             -- A letter in the INBOX whose place somebody decided (decided_at: a person's move, or
             -- the gate admitting an answer to their writing) sits where a decision put it: the
             -- partition's twin keeps it out of the queue and out of these counts alike.
             ${anyOf(sql`fs.desired_folder in ${undecidedResidences}
               and not (fs.desired_folder = 'INBOX' and fs.decided_at is not null)`)} as undecided_residence,
             -- A physical hold cannot borrow activity from mail filed elsewhere.
             ${anyOf(sql`(fs.desired_folder = 'INBOX' and fs.decided_at is null)
               or (fs.desired_folder = 'ohmail/Screener' and m.deleted_at is null and ${letterActive})`)} as waiting_letter,
             -- A held claim that keeps its sender waiting, per row: the queue's own term
             -- (heldClaimWaitsSql, read by senderHasHeldClaimSql), so the count and the list agree,
             -- the person skip and its authentication half included.
             ${anyOf(heldClaimWaitsSql(d, ctx.accountId, {
               folder: sql`fs.desired_folder`, deletedAt: sql`m.deleted_at`, senderCheck: sql`m.sender_check`,
               by: sql`m.sender_check_by`, date: sql`m.date`, arrivedAt: sql`m.arrived_at`,
               recordedAt: sql`m.created_at`, mailboxId: sql`m.mailbox_id`,
               sender: sql`lower(m.from_address)`, auth: sql`m.auth_verdict`, brand: sql`m.sender_check_brand`,
               unconfirmed: sql`m.unconfirmed_hold`,
             }, set, SCREENING_AUTH_VERDICTS))}
               as held_claim,
             -- A letter at the gate that arrived inside the cutline, whatever its Date: the queue's term.
             ${anyOf(heldArrivedInsideSql(d, {
               folder: sql`fs.desired_folder`, deletedAt: sql`m.deleted_at`, date: sql`m.date`,
               arrivedAt: sql`m.arrived_at`, recordedAt: sql`m.created_at`, mailboxId: sql`m.mailbox_id`,
             }, set))}
               as held_arrival,
             ${anyOf(sql`fs.desired_folder = 'ohmail/Screener' and m.deleted_at is null
               and ${hasScreenerReview(sql`m.account_id`, sql`m.id`)}`)} as held_review
        from messages m
        join folder_state fs on fs.message_id = m.id
       where m.account_id = ${d.castUuid(ctx.accountId)}
         and fs.desired_folder in ${folders}${liveRows}
         -- The account itself, by the one predicate the queue page and the suggest set ask too.
         and not ${senderIsOwnSql(d, ctx.accountId, sql`lower(m.from_address)`)}
       group by 1${perMailbox === null ? sql`` : sql`, 2`}
    ),
    classified as (
      select i.addr, i.undecided_residence, i.held_review,
             -- The two CTEs above and the shared predicate now decide a DESTINATION the same way
             -- (both through destinationIsDecisionSql), so the rule arms agree by construction
             -- rather than by having been read side by side. The OR is still carried: the shared
             -- expression's own contribution is the CONTACT arm and the gate's defeat of it, which
             -- these CTEs do not have. A sender the queue refuses to list can never be one this
             -- count still calls first-time. (NO BACKTICKS in this template literal -- see above.)
             -- A claim the gate holds inside the cutline makes a decided sender waiting again (mail
             -- 0147, 0148): the queue's own term, so the count beside the Screener counts the sender its list shows.
             ((exists (select 1 from decided_sender r where r.m = i.addr)
              or (${d.strpos(sql`i.addr`, sql`'@'`)} > 0
                  and exists (select 1 from decided_domain dd
                               where dd.m = ${d.substr(sql`i.addr`, sql`${d.strpos(sql`i.addr`, sql`'@'`)} + 1`)}))
              or ${senderIsDecidedSql(d, ctx.accountId, sql`i.addr`)})
              and not i.held_review
              and not ${senderHasHeldClaimSql(d, ctx.accountId, sql`i.addr`, set, SCREENING_AUTH_VERDICTS, gone)}) as decided,
             (i.waiting_letter or i.held_claim or i.held_arrival or i.held_review) as waiting,
             (${active} or i.held_claim or i.held_arrival or i.held_review) as active
        from inbound i
    )${perMailbox === null ? sql`` : sql`,
    per_sender as (
      select addr,
             max(case when decided then 1 else 0 end) = 1
               and max(case when held_review then 1 else 0 end) = 0 as decided,
             max(case when undecided_residence then 1 else 0 end) = 1 as undecided_residence,
             max(case when waiting then 1 else 0 end) = 1 as waiting,
             max(case when active then 1 else 0 end) = 1 as active
        from classified group by addr
    )`}
    select count(*) filter (where decided)                        as decided,
           count(*) filter (where not decided and undecided_residence and active and waiting)
                                                                  as active_undecided,
           count(*) filter (where not decided and undecided_residence and not active)
                                                                  as dormant_undecided
      from ${perMailbox === null ? sql`classified` : sql`per_sender`}
  `);

  // The driver split this used to carry is gone: `d.exec` returns rows POSITIONALLY on both
  // stores, so there is no array-or-`{rows}` shape left to decide between. The three positions
  // are the three counts the statement selects, in that order.
  const r = rows[0] ?? [];
  return {
    decidedSenders: Number(r[0] ?? 0),
    activeUndecidedSenders: Number(r[1] ?? 0),
    dormantUndecidedSenders: Number(r[2] ?? 0),
  };
}

/**
 * Is there screening work waiting? The honest form of "is the backlog empty". The predicate this
 * replaces asked whether any mail sat in the Screener FOLDER, which answers a different question:
 * after a migration that folder can hold thousands of messages from senders nobody will ever be
 * asked about, because they went quiet years ago — a permanent backlog that never empties.
 * Dormant senders are not work; only a sender with unread or recent mail and no decision behind
 * them is.
 */
export async function hasUndecidedActiveSenders(
  ctx: ServiceContext, opts: CutlineOptions = {},
): Promise<boolean> {
  return (await cutlineCounts(ctx, opts)).activeUndecidedSenders > 0;
}
