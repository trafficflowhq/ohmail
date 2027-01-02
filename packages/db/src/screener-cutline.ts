import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { pgOnly, type Dialect } from "./dialect/index.js";
import {
  CUTLINE_ACTIVITY_FOLDERS, CUTLINE_ALLOW_DESTINATIONS, CUTLINE_DECIDED_DESTINATIONS, CUTLINE_GATE_FOLDER,
} from "./screener-apply.js";
export {
  CUTLINE_ACTIVITY_FOLDERS, CUTLINE_ALLOW_DESTINATIONS, CUTLINE_DECIDED_DESTINATIONS, CUTLINE_GATE_FOLDER,
  CUTLINE_PRESENTED_FOLDERS, CUTLINE_SPAM_FOLDER,
} from "./screener-apply.js";
import { provenanceRankSql, ruleCanNameDomainSql, ruleMatchKeySql, ruleNamesSenderSql, ruleSetNamesSenderSql } from "./rule-match-sql.js";
import { SCREENER_ACT_TRIGGER_PREFIX } from "./rule-decided-by.js";
import { authScreensSql } from "./screening-verdicts.js";

/**
 * The cutline, as SQL — one implementation of "is this sender still worth a decision", for every
 * server-side reader. It lived only inside `consent-cutline.ts#cutlineCounts`, so `GET /consent`
 * counted WAITING senders through the cutline while `GET /screener` listed every sender with mail
 * in the folder — the queue offered senders whose newest mail was years old. In `db`, not
 * `services`: the auto-suggest pass is a reader and its closure is core + db; not `core`, because
 * it names two tables. Every construct is STORE-NEUTRAL: the phone runs this engine on the device
 * store, and no cutline test would refuse a Postgres-only spelling — every one is a Postgres
 * twin. Casts and timestamps go through the {@link Dialect}.
 */

/**
 * RE-DECLARED, not imported: `db` may not depend on `@trafficflow/core` (see
 * `screener-apply.ts`), which is where the product default lives. Pinned equal to core's and to
 * the client engine's copy by `consent-cutline.pg.test.ts` — three names, one value.
 */
export const CUTLINE_DEFAULT_DORMANCY_DAYS = 60;

/**
 * TRUE when any row in the group satisfies `cond` — the server's `bool_or`, spelled so both
 * stores accept it. The device store has no boolean aggregate and no boolean type; a predicate
 * aggregates as the largest of its 0/1 values. Exported so the three readers share ONE spelling
 * rather than each closing over its own copy.
 */
export function anyOf(cond: SQL): SQL {
  return sql`(max(case when ${cond} then 1 else 0 end) = 1)`;
}

/**
 * THE INSTANT THE CUTLINE DATES A MESSAGE BY — the `Date:` header, else the arrival.
 *
 * `Date:` is sender-written and nullable, so any stranger can send mail this column holds NULL
 * for; `created_at` is when the mailbox recorded the message, which nobody outside can withhold.
 * Both readers used the header alone, as did the client engine's `messageMs`: a message filed at
 * the gate a minute earlier presented under History — "hasn't written in a while" about mail that
 * had just arrived. Exported so the readers share one spelling; `coalesce` needs no dialect
 * member for {@link anyOf}'s reason, on the store's own timestamp type either side.
 */
export function cutlineInstant(c: { date: SQL; arrivedAt: SQL }): SQL {
  return sql`coalesce(${c.date}, ${c.arrivedAt})`;
}

/**
 * THE INSTANT THE SCREENER QUEUE ORDERS A HELD MESSAGE BY — {@link cutlineInstant}, to the
 * millisecond a cursor carries. The page, the two worker passes and the correspondent read pick a
 * sender's representative by it, so all four name one message; an undated message sorts at its
 * arrival rather than at 1970, where a sender the cutline admits sank to the bottom of the queue.
 */
export function heldSortKey(d: Dialect, c: { date: SQL; arrivedAt: SQL }): SQL<Date> {
  return d.truncMs(cutlineInstant(c)) as SQL<Date>;
}

export interface CutlineFacts {
  /** `account_settings.screening_baseline_at`, or null for an account that never decided. */
  baselineAt?: Date | null;
  /** `account_settings.dormancy_days`, or null for the product default. */
  dormancyDays?: number | null;
  /** `account_settings.screening_scope`. Anything but `'all_time'` is the window. */
  scope?: string | null;
  now: Date;
}

export interface ResolvedCutline {
  /** The backlog edge. Bound through {@link Dialect.ts}, never cast by hand. */
  cutoff: Date;
  /** Is a baseline in force? Decides WHICH unread term applies — never the cutoff. */
  baselined: boolean;
  /** `'all_time'`: every undecided sender is active whatever any date says. */
  allTime: boolean;
}

/**
 * ONE CUTLINE, OR ONE PER MAILBOX (RULING-026): a reader applies each mailbox's ORGANIZER's window,
 * so the queue's one predicate carries the window of the mailbox each row sits in. A map whose
 * values are all one cutline is that cutline, and the SQL is the single form byte for byte.
 */
export type CutlineSet = ResolvedCutline | ReadonlyMap<string, ResolvedCutline>;

function sameCutline(a: ResolvedCutline, b: ResolvedCutline): boolean {
  return a.cutoff.getTime() === b.cutoff.getTime() && a.baselined === b.baselined && a.allTime === b.allTime;
}

/** The set as one cutline when every mailbox shares it, else its per-mailbox arms (ordered by id). */
export function cutlineArms(set: CutlineSet): { one: ResolvedCutline } | { arms: Array<[string, ResolvedCutline]> } {
  if (!(set instanceof Map)) return { one: set as ResolvedCutline };
  const arms = [...set.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (arms.length > 0 && arms.every(([, c]) => sameCutline(c, arms[0]![1]))) return { one: arms[0]![1] };
  return { arms };
}

/**
 * `f` of the cutline the row's mailbox carries: `case <mailbox> when … then … else <admit> end`.
 * The `else` arm ADMITS (`true` unless the caller names its own admitting form) — a mailbox the set
 * does not name (added since it was read) is listed whole, never retired by a window nobody stated.
 * Store-neutral: a boolean CASE in a WHERE or HAVING.
 */
export function perMailboxSql(
  d: Dialect, arms: ReadonlyArray<[string, ResolvedCutline]>, mailboxExpr: SQL, f: (c: ResolvedCutline) => SQL,
  admit: SQL = sql`true`,
): SQL {
  if (arms.length === 0) return admit;
  const whens = arms.map(([id, c]) => sql`when ${d.castUuid(id)} then (${f(c)})`);
  return sql`(case ${mailboxExpr} ${sql.join(whens, sql` `)} else (${admit}) end)`;
}

/**
 * Resolve the stored answers into the three facts the predicate needs.
 *
 * `baselined` is separate from the cutoff on purpose: with a baseline, unread mail counts only
 * inside the window; without one, any unread mail at all outranks age, which is the behaviour
 * every account had before the baseline column existed. An unparseable baseline reads as ABSENT
 * rather than as epoch 0 — a 1970 baseline would pin every sender in the queue for ever.
 */
export function resolveCutline(f: CutlineFacts): ResolvedCutline {
  const days = typeof f.dormancyDays === "number" && Number.isFinite(f.dormancyDays) && f.dormancyDays > 0
    ? f.dormancyDays
    : CUTLINE_DEFAULT_DORMANCY_DAYS;
  const baseMs = f.baselineAt == null ? null : f.baselineAt.getTime();
  const baselined = baseMs !== null && Number.isFinite(baseMs);
  const measuredFrom = baselined ? baseMs! : f.now.getTime();
  return {
    cutoff: new Date(measuredFrom - days * 24 * 60 * 60 * 1000),
    baselined,
    allTime: f.scope === "all_time",
  };
}

/**
 * The ACTIVE test over a sender's three aggregates, which is the whole rule — or over one
 * message's own three values, where a reader asks whether ANY message satisfies it.
 *
 * `newest` is the newest {@link cutlineInstant} in the group, so an undated message is weighed by
 * its arrival rather than read as "not recent". The null test stays because this builder does not
 * own the expression — a caller can hand it one that answers NULL, and a sender with no datable
 * mail at all must not read as active on a comparison against nothing. The comparison binds
 * through `d.ts`, so the instant is the STORE's own timestamp type on both arms.
 */
export function activeSenderExpr(
  d: Dialect,
  c: ResolvedCutline,
  a: { anyUnread: SQL; anyUnreadInWindow: SQL; newest: SQL },
): SQL {
  if (c.allTime) return sql`true`;
  const unread = c.baselined ? a.anyUnreadInWindow : a.anyUnread;
  return sql`(${unread} or (${a.newest} is not null and ${a.newest} >= ${d.ts(c.cutoff)}))`;
}

/**
 * A ROW OF A MAILBOX THAT STILL ASKS: its mailbox is none of `gone` (`readGoneMailboxIds`: erased,
 * or removed with the copy kept). A removed mailbox's mail makes nobody waiting, active or claimed.
 * `undefined` when nothing is gone, so a reader's SQL is what it was without one.
 */
export function notGoneSql(d: Dialect, mailboxExpr: SQL | AnyColumn, gone: readonly string[]): SQL | undefined {
  if (gone.length === 0) return undefined;
  return sql`${mailboxExpr} not in (${sql.join(gone.map((id) => d.castUuid(id)), sql`, `)})`;
}

/** {@link notGoneSql} as a trailing `and` conjunct of a probe's own WHERE, or nothing. */
function andNotGone(d: Dialect, mailboxExpr: SQL, gone: readonly string[]): SQL {
  const live = notGoneSql(d, mailboxExpr, gone);
  return live === undefined ? sql`` : sql` and ${live}`;
}

/**
 * IS THIS ROW'S SENDER STILL WORTH A DECISION — the correlated form a row-level reader needs.
 *
 * `senderExpr` is the outer query's already-lowercased address. {@link activeSenderExpr} is asked
 * of each MESSAGE, its operands the row's own: an `or` of "any row" terms is "any row of the or",
 * so one message that satisfies it is the group's answer, and a mailbox's window applies to the rows
 * of that mailbox exactly as it did to its group. Asked per row, the probe stops at the first such
 * message and dates a row before it reads its folder; the grouped form read every message of the
 * sender and its folder (74k: 3.5k senders, about 55 ms per read). Same builder, same answer.
 * A `gone` mailbox's mail is left out ({@link notGoneSql}).
 *
 * `candidates` names the senders whose activity is asked once, as a set, where row security keeps
 * the index on `lower(from_address)` out of reach ({@link heldSenderKeysSql}).
 */
export function senderIsActiveSql(
  d: Dialect, accountId: string, senderExpr: SQL, set: CutlineSet, gone: readonly string[],
  opts: { candidates?: SQL } = {},
): SQL {
  const sender = sql`and lower(mc.from_address) = ${senderExpr}`;
  const exists = sql`exists (select 1 ${activeSenderRowsSql(d, accountId, set, gone, sender)})`;
  if (d.name !== "pg" || !opts.candidates) return exists;
  // A role under PostgreSQL row security cannot seek the index on lower(from_address).
  // Keep the indexed probe on stores where the role can use it.
  return sql`case when pg_catalog.row_security_active('public.messages')
    then ${senderExpr} in (${activeSenderKeysSql(d, accountId, set, gone, opts.candidates)})
    else ${exists} end`;
}

/**
 * EVERY SENDER WITH MAIL AT THE GATE, as plain rows: the candidates a worker pass hands
 * {@link senderIsActiveSql}. Not read from the pass's window: Postgres estimates a filter over window
 * output at one row and then joins every message of the account to it by a nested loop, and a
 * reference to the window keeps the activity scan from running in parallel.
 */
export function heldSenderKeysSql(d: Dialect, accountId: string, gone: readonly string[]): SQL {
  const account = d.castUuid(accountId);
  const folderAccount = d.name === "pg" ? sql` and hf.account_id = ${account}` : sql``;
  return sql`select lower(hm.from_address) from messages hm
      join folder_state hf on hf.message_id = hm.id${folderAccount}
     where hm.account_id = ${account}
       and hf.desired_folder = ${CUTLINE_GATE_FOLDER}
       and hm.deleted_at is null${andNotGone(d, sql`hm.mailbox_id`, gone)}`;
}

/** One set of active senders, for a queue read where RLS prevents a per-sender index seek. */
export function activeSenderKeysSql(
  d: Dialect, accountId: string, set: CutlineSet, gone: readonly string[], candidates?: SQL, messageRows?: SQL,
): SQL {
  if (d.name === "pg" && candidates !== undefined) {
    // Read the representatives once. An array expanded in FROM lets parallel workers join the
    // same small set without scanning the representatives' materialized relation themselves.
    const wanted = pgOnly(sql`and exists (
      select 1 from unnest(array(${candidates})) as wanted(sender)
      where wanted.sender = lower(mc.from_address)
    )`);
    const matches = activeSenderFilter(d, accountId, set, gone, wanted);
    const source = messageRows ?? sql`messages`;
    // A single presented letter answers for its sender. Stop looking up folders
    // as soon as one matches, even during an import with many unread copies.
    return pgOnly(sql`with matching as materialized (
        select lower(mc.from_address) as sender, array_agg(mc.id) as ids
        from ${source} mc ${matches} group by lower(mc.from_address)
      )
      select m.sender from matching m where exists (
        select 1 from unnest(m.ids) as letter(id)
        join folder_state f on f.message_id = letter.id and f.account_id = ${d.castUuid(accountId)}
        where f.desired_folder in ${activityFolders()}
      )`);
  }
  const all = sql`select distinct lower(mc.from_address) as sender
    ${activeSenderRowsSql(d, accountId, set, gone, sql``, messageRows)}`;
  return candidates === undefined ? all : sql`with activity as materialized (${all})
    select sender from activity where sender in (${candidates})`;
}

/** A presented message can make its sender active under the window of its own mailbox. */
export function activeSenderMessageSql(
  d: Dialect, set: CutlineSet, row: { at: SQL; unread: SQL; mailboxId: SQL },
): SQL {
  const activeAt = (c: ResolvedCutline): SQL => activeSenderExpr(d, c, {
    anyUnread: row.unread,
    anyUnreadInWindow: sql`(${row.unread} and ${row.at} is not null and ${row.at} >= ${d.ts(c.cutoff)})`,
    newest: row.at,
  });
  const split = cutlineArms(set);
  return "one" in split ? activeAt(split.one) : perMailboxSql(d, split.arms, row.mailboxId, activeAt);
}

function activityFolders(): SQL {
  return sql`(${sql.join(CUTLINE_ACTIVITY_FOLDERS.map((f) => sql`${f}`), sql`, `)})`;
}

function activeSenderFilter(
  d: Dialect, accountId: string, set: CutlineSet, gone: readonly string[], sender: SQL,
): SQL {
  const at = cutlineInstant({ date: sql`mc.date`, arrivedAt: sql`mc.created_at` });
  const active = activeSenderMessageSql(d, set, { at, unread: sql`mc.unread`, mailboxId: sql`mc.mailbox_id` });
  const split = cutlineArms(set);
  // With a baseline both arms need the window, so it is also a top-level conjunct: a range of mail
  // 0157's index under a generic plan and on the device store, where the planner never merges it.
  const window = "one" in split && split.one.baselined && !split.one.allTime
    ? sql` and ${at} >= ${d.ts(split.one.cutoff)}` : sql``;
  return sql`where mc.account_id = ${d.castUuid(accountId)}
      ${sender}${window}${andNotGone(d, sql`mc.mailbox_id`, gone)}
      and ${active}`;
}

function activeSenderRowsSql(
  d: Dialect, accountId: string, set: CutlineSet, gone: readonly string[], sender: SQL, messageRows: SQL = sql`messages`,
): SQL {
  const account = d.castUuid(accountId);
  const folderAccount = d.name === "pg" ? sql`and fsc.account_id = ${account}` : sql``;
  return sql`from ${messageRows} mc
      join folder_state fsc on fsc.message_id = mc.id ${folderAccount}
      ${activeSenderFilter(d, accountId, set, gone, sender)}
       and fsc.desired_folder in ${activityFolders()}`;
}

/** {@link CUTLINE_DECIDED_DESTINATIONS} as a predicate — the same question off the wire. */
export function destinationIsDecision(destination: string | null | undefined): boolean {
  return destination != null && CUTLINE_DECIDED_DESTINATIONS.includes(destination);
}

/**
 * …and as SQL, over whichever spelling of the column the caller holds. Both readers take this
 * rather than an `in`-list or a `<>` of their own, which is the whole of the fix: the set the
 * queue subtracts and the set the release screen counts are now one expression.
 */
export function destinationIsDecisionSql(destination: SQL): SQL {
  const list = sql`(${sql.join(CUTLINE_DECIDED_DESTINATIONS.map((f) => sql`${f}`), sql`, `)})`;
  return sql`${destination} in ${list}`;
}

/**
 * HAS THIS ACCOUNT ALREADY DECIDED IT KNOWS THIS SENDER — the queue's other half. The cutline asks
 * whether a sender is still worth ASKING about; this asks whether they were already ANSWERED.
 * A DECISION is an enabled `sender`/`domain` rule naming the author and sending them anywhere but
 * the gate ({@link CUTLINE_DECIDED_DESTINATIONS} — Spam and Screened included since 0.19.2), or a
 * `contacts` row; a rule pinning the sender TO the gate says "keep asking me" and alone defeats
 * the contact arm. {@link ruleNamesSenderSql} is `matchPredicate`'s normalisation in SQL, so
 * the set this excludes is the set a rule moves. An address with its own rule TO the gate is not decided by a
 * rule on a subject or for its domain ({@link askedAgainSql}): the gate holds their mail, which nothing would show.
 */
export function senderIsDecidedSql(d: Dialect, accountId: string, senderExpr: SQL): SQL {
  const kind = sql`rd.kind`;
  const match = sql`rd.match`;
  const destination = sql`rd.destination`;
  const ruleFor = (side: SQL): SQL => {
    const source = sql`from rules rd
     where rd.account_id = ${d.castUuid(accountId)}
       and rd.enabled
       and ${side}`;
    return d.name === "pg" ? ruleSetNamesSenderSql(d, { kind, match, destination }, senderExpr, source)
      : sql`exists (select 1 ${source} and ${ruleNamesSenderSql(d, { kind, match, destination }, senderExpr)})`;
  };
  const contacts = sql`from contacts cd where cd.account_id = ${d.castUuid(accountId)}`;
  const known = d.name === "pg"
    ? sql`(${senderExpr} in (select lower(cd.address) ${contacts})) is true`
    : sql`exists (select 1 ${contacts} and lower(cd.address) = ${senderExpr})`;
  return sql`(
    (${ruleFor(destinationIsDecisionSql(destination))} and not ${askedAgainSql(d, accountId, senderExpr)})
    or (${known} and not ${ruleFor(sql`${destination} = ${CUTLINE_GATE_FOLDER}`)})
  )`;
}

/**
 * ASKED TO BE ASKED ABOUT AGAIN: an enabled rule for all of this address's mail to the gate, where no other rule for all
 * of it ranks before, as the router ranks them: a higher priority, or at the same one the address's own rule that holds
 * mail back too, by who wrote it and then by id. The client's twin is `ConsentIndex.asked`. Not correlated with the sender, so it is read once per query.
 */
export function askedAgainSql(d: Dialect, accountId: string, senderExpr: SQL, includeDomains = false): SQL {
  const key = ruleMatchKeySql(sql`ra.match`);
  const other = ruleMatchKeySql(sql`rw.match`);
  const allow = sql`(${sql.join(CUTLINE_ALLOW_DESTINATIONS.map((f) => sql`${f}`), sql`, `)})`;
  const written = provenanceRankSql(sql`rw.provenance`);
  const asked = provenanceRankSql(sql`ra.provenance`);
  const gate = sql`ra.account_id = ${d.castUuid(accountId)}
       and ra.enabled and ra.destination = ${CUTLINE_GATE_FOLDER}
       and ra.subject_contains is null and ra.body_contains is null`;
  const decision = sql`rw.account_id = ra.account_id and rw.enabled and ${destinationIsDecisionSql(sql`rw.destination`)}
       and rw.subject_contains is null and rw.body_contains is null`;
  const beatsTwin = sql`${other} = ${key}
       and (rw.priority > ra.priority or (rw.priority = ra.priority and rw.destination not in ${allow}
         and (${written} < ${asked} or (${written} = ${asked} and rw.id < ra.id))))`;
  const address = sql`((${senderExpr} in (
    select ${key} from rules ra
     where ${gate} and ra.kind = 'sender'
       and not exists (
         select 1 from rules rw
          where ${decision} and ((rw.kind = 'sender' and ${beatsTwin})
              or (rw.kind = 'domain' and rw.priority > ra.priority and ${other} = ${d.domainOf(key)})))
  )) is true)`;
  if (!includeDomains) return address;

  // The correspondent pass also respects a whole domain at the gate. Compute the exceptions
  // once per statement: at equal priority the address beats the domain, even for an allow.
  const domain = sql`${gate} and ra.kind = 'domain'`;
  return sql`(${address} or (
    (${d.domainOf(senderExpr)} in (
      select ${key} from rules ra where ${domain}
       and not exists (select 1 from rules rw where ${decision} and rw.kind = 'domain'
         and ${ruleCanNameDomainSql(other, sql`rw.destination`)} and ${beatsTwin})
    )) is true and ${senderExpr} not in (
      select ${other} from rules ra join rules rw on ${decision}
       and rw.kind = 'sender' and ${d.domainOf(other)} = ${key}
       where ${domain} group by ${other} having max(rw.priority) >= max(ra.priority)
    )))`;
}

/**
 * The pass keeps a letter with a screening verdict under an admitting rule. A denying rule
 * still moves it. The count uses that same condition.
 */
export function releaseMoves(auth: SQL | AnyColumn, destination: SQL | AnyColumn): SQL {
  return sql`not (${destination} in (${sql.join(
    CUTLINE_ALLOW_DESTINATIONS.map((f) => sql`${f}`), sql`, `,
  )}) and ${authScreensSql(sql`${auth}`)})`;
}

/**
 * A HELD ROW THE IDENTITY CHECKS KEEP: a company claim (`'impersonation'`, mail 0148), or a letter the
 * gate held because nothing confirmed a company's own address (`unconfirmed_hold`, mail 0176). The
 * release doors read {@link notHeldForIdentitySql}, its NULL-safe negation.
 */
export function heldForIdentitySql(r: { senderCheck: SQL | AnyColumn; unconfirmed: SQL | AnyColumn }): SQL {
  return sql`(${r.senderCheck} = 'impersonation' or ${r.unconfirmed} is true)`;
}

/** No claim and no unconfirmed hold ({@link heldForIdentitySql}): NULL in either column reads as none. */
export function notHeldForIdentitySql(r: { senderCheck: SQL | AnyColumn; unconfirmed: SQL | AnyColumn }): SQL {
  return sql`((${r.senderCheck} is null or ${r.senderCheck} <> 'impersonation') and ${r.unconfirmed} is not true)`;
}

/**
 * HELD FOR WANT OF CONFIRMATION AND NOTHING ELSE: the mark and no company claim. The one hold a domain
 * rule a person wrote answers ({@link senderHasPersonConsentSql}); a claim keeps the identity fact's terms.
 */
export function heldUnconfirmedOnlySql(r: { senderCheck: SQL | AnyColumn; unconfirmed: SQL | AnyColumn }): SQL {
  return sql`(${r.unconfirmed} is true and (${r.senderCheck} is null or ${r.senderCheck} <> 'impersonation'))`;
}

/**
 * A HELD CLAIM INSIDE THE CUTLINE: a live row at the gate marked `'impersonation'`, dated by WHO wrote
 * the fact (mail 0149). The store's own write at ingest dates it by the row's record time, once the
 * mailbox's first import had finished: a first import is old mail, however recently recorded. A fact
 * given later to a row stored before it existed (`'backfill'`) never counts, so the update puts no old
 * mail back in the queue. A fact from a build older than the column (NULL) is dated by its arrival key
 * ({@link Dialect.arrivalKey}). A letter held for want of confirmation (`unconfirmed`, mail 0176) is
 * dated by its record time alone, a first import's included: the gate holds only a letter young enough
 * to check, so no such hold is old mail. One spelling, two readers; the client's twin is `claimInside`.
 */
export function heldClaimInsideSql(
  d: Dialect,
  r: {
    folder: SQL; deletedAt: SQL; senderCheck: SQL; by: SQL; date: SQL; arrivedAt: SQL; recordedAt: SQL; mailboxId: SQL;
    unconfirmed: SQL;
  },
  cutoff: Date | CutlineSet,
): SQL {
  if (!(cutoff instanceof Date)) {
    const split = cutlineArms(cutoff);
    // The row's own mailbox's cutoff: the claim is dated against the window that mailbox is read by.
    return "one" in split ? heldClaimInsideSql(d, r, split.one.cutoff)
      : perMailboxSql(d, split.arms, r.mailboxId, (c) => heldClaimInsideSql(d, r, c.cutoff),
        // Admitting a claim is dating it against no window, never calling every row a claim.
        heldClaimInsideSql(d, r, new Date(0)));
  }
  const cut = d.ts(cutoff);
  const importDone = sql`(select mbi.initial_import_completed_at from mailboxes mbi where mbi.id = ${r.mailboxId})`;
  return sql`(${r.folder} = ${CUTLINE_GATE_FOLDER} and ${r.deletedAt} is null
    and ((${r.senderCheck} = 'impersonation'
        and ((${r.by} = 'ingest' and ${r.recordedAt} >= ${cut} and ${r.recordedAt} > ${importDone})
          or (${r.by} is null and ${d.arrivalKey(r.date, r.arrivedAt)} >= ${cut})))
      or (${r.unconfirmed} is true and ${r.recordedAt} >= ${cut})))`;
}

/**
 * A LETTER AT THE GATE THAT ARRIVED INSIDE THE CUTLINE: a live row in the Screener dated by its arrival
 * key ({@link Dialect.arrivalKey}, the wire's `sortAt`), the clock the gate held it by. An old `Date:`
 * (a calendar stamp, a re-sent letter) cannot retire mail the gate just held. A row with no recorded
 * arrival (`arrived_at`, mail 0119) never counts, nor does one the mailbox's first import recorded
 * (old mail, as {@link heldClaimInsideSql} reads it). All time and an unnamed mailbox read no window.
 * The client's twin is `consent-cutline.ts#senderActivity`.
 */
export function heldArrivedInsideSql(
  d: Dialect,
  r: { folder: SQL; deletedAt: SQL; date: SQL; arrivedAt: SQL; recordedAt: SQL; mailboxId: SQL; importDone?: SQL },
  set: CutlineSet,
): SQL {
  const importDone = r.importDone ?? sql`(select mbi.initial_import_completed_at from mailboxes mbi where mbi.id = ${r.mailboxId})`;
  const inside = (c: ResolvedCutline | null): SQL => {
    const held = sql`${r.folder} = ${CUTLINE_GATE_FOLDER} and ${r.deletedAt} is null and ${r.arrivedAt} is not null`;
    const window = c === null || c.allTime ? sql`` : sql` and ${d.arrivalKey(r.date, r.arrivedAt)} >= ${d.ts(c.cutoff)}`;
    // Last, so the mailbox is looked up only for a row inside the window.
    return sql`(${held}${window} and ${r.recordedAt} > ${importDone})`;
  };
  const split = cutlineArms(set);
  return "one" in split ? inside(split.one) : perMailboxSql(d, split.arms, r.mailboxId, inside, inside(null));
}

/**
 * THIS SENDER HAS A LETTER AT THE GATE THAT ARRIVED INSIDE THE CUTLINE ({@link heldArrivedInsideSql}),
 * as a correlated probe: the readers carry it as a window mark instead; this is the reference shape.
 * Undecided senders only, by the caller. A `gone` mailbox's mail is left out ({@link notGoneSql}).
 */
export function senderHasHeldArrivalSql(
  d: Dialect, accountId: string, senderExpr: SQL, set: CutlineSet, gone: readonly string[],
): SQL {
  return sql`exists (
    select 1 from messages am
      join folder_state af on af.message_id = am.id
     where am.account_id = ${d.castUuid(accountId)}
       and lower(am.from_address) = ${senderExpr}${andNotGone(d, sql`am.mailbox_id`, gone)}
       and ${heldArrivedInsideSql(d, {
         folder: sql`af.desired_folder`, deletedAt: sql`am.deleted_at`, date: sql`am.date`,
         arrivedAt: sql`am.arrived_at`, recordedAt: sql`am.created_at`, mailboxId: sql`am.mailbox_id`,
       }, set)}
  )`;
}

/**
 * HELD BY THE IDENTITY FACT (mail 0148): a message of this sender sits at the gate naming a company
 * its address is not, or held because nothing confirmed a company's own address (mail 0176) —
 * whatever rule or contact decided the sender otherwise (the act's promotion, a domain rule, an
 * inferred contact). Such a sender is waiting again while the claim keeps them so
 * ({@link heldClaimWaitsSql}); no release takes the row whatever its age. `screening` is core's
 * `SCREENING_AUTH_VERDICTS` ({@link personSkipSql}). A `gone` mailbox's claim keeps nobody waiting.
 */
export function senderHasHeldClaimSql(
  d: Dialect, accountId: string, senderExpr: SQL, cutoff: Date | CutlineSet, screening: readonly string[],
  gone: readonly string[],
): SQL {
  const sender = sql`and lower(hm.from_address) = ${senderExpr}`;
  return sql`exists (select 1 ${heldClaimRowsSql(d, accountId, senderExpr, cutoff, screening, gone, sender)})`;
}

/** All senders with a waiting claim, found through the held-folder index once per page. */
export function heldClaimKeysSql(
  d: Dialect, accountId: string, cutoff: CutlineSet, screening: readonly string[], gone: readonly string[],
  messageRows: SQL = sql`messages`,
): SQL {
  const account = d.castUuid(accountId);
  const sender = sql`lower(hm.from_address)`;
  const held = sql`and hf.desired_folder = ${CUTLINE_GATE_FOLDER} and hf.account_id = ${account}`;
  const marked = heldForIdentitySql({ senderCheck: sql`sender_check`, unconfirmed: sql`unconfirmed_hold` });
  // Evaluate the consent predicates after selecting the account's marked letters.
  return sql`with marked as materialized (
    select account_id, id, mailbox_id, from_address, sender_check, sender_check_by, date,
      arrived_at, created_at, deleted_at, auth_verdict, sender_check_brand, unconfirmed_hold
    from ${messageRows} where account_id = ${account} and deleted_at is null and ${marked}
    ${andNotGone(d, sql`mailbox_id`, gone)}
  )
  select distinct ${sender} as sender ${heldClaimRowsSql(d, accountId, sender, cutoff, screening, [], held, sql`marked`)}`;
}

function heldClaimRowsSql(
  d: Dialect, accountId: string, fromAddress: SQL, cutoff: Date | CutlineSet,
  screening: readonly string[], gone: readonly string[], extra: SQL, source: SQL = sql`messages`,
): SQL {
  const waits = heldClaimWaitsSql(d, accountId, {
    folder: sql`hf.desired_folder`, deletedAt: sql`hm.deleted_at`, senderCheck: sql`hm.sender_check`,
    by: sql`hm.sender_check_by`, date: sql`hm.date`, arrivedAt: sql`hm.arrived_at`,
    recordedAt: sql`hm.created_at`, mailboxId: sql`hm.mailbox_id`, sender: fromAddress, auth: sql`hm.auth_verdict`,
    brand: sql`hm.sender_check_brand`, unconfirmed: sql`hm.unconfirmed_hold`,
  }, cutoff, screening);
  return sql`from ${source} hm
      join folder_state hf on hf.message_id = hm.id
     where hm.account_id = ${d.castUuid(accountId)}
       ${extra}${andNotGone(d, sql`hm.mailbox_id`, gone)}
       and ${waits}`;
}

/**
 * A HELD CLAIM THAT KEEPS ITS SENDER WAITING: inside the cutline ({@link heldClaimInsideSql}) and not
 * skipped for a person's consent ({@link personSkipSql}). One row's answer, read by the queue's
 * `exists` and the count's aggregate alike, so the two cannot ask different questions.
 */
export function heldClaimWaitsSql(
  d: Dialect, accountId: string, r: Parameters<typeof heldClaimInsideSql>[1] & { sender: SQL; auth: SQL; brand: SQL },
  cutoff: Date | CutlineSet, screening: readonly string[],
): SQL {
  const skip = personSkipSql(d, accountId, {
    ...r, unconfirmedOnly: heldUnconfirmedOnlySql({ senderCheck: r.senderCheck, unconfirmed: r.unconfirmed }),
  }, screening);
  return sql`(${heldClaimInsideSql(d, r, cutoff)} and not ${skip})`;
}

/**
 * THE PERSON SKIP, ONE SPELLING: a person consented to the address for this row's claim
 * ({@link senderHasPersonConsentSql}) and the row's STORED authentication verdict is not one the gate
 * screens on, so the gate would not hold this row now. `unconfirmedOnly` is the row's
 * {@link heldUnconfirmedOnlySql}, the hold a person's domain rule answers too. `screening` is core's
 * `SCREENING_AUTH_VERDICTS`, handed in by the caller: this package does not import core and spells no
 * verdict of its own. The queue, the count and the release doors read it; the client's twin is
 * `consent-cutline.ts#personSkip`.
 */
export function personSkipSql(
  d: Dialect, accountId: string, row: { sender: SQL; auth: SQL; brand: SQL; unconfirmedOnly: SQL },
  screening: readonly string[],
): SQL {
  const screens = screening.length === 0 ? sql`false`
    : sql`coalesce(${row.auth}, '') in (${sql.join(screening.map((v) => sql`${v}`), sql`, `)})`;
  return sql`(${senderHasPersonConsentSql(d, accountId, row.sender, row.brand, row.unconfirmedOnly)} and not (${screens}))`;
}

/**
 * `@trafficflow/core/rule-order#PERSON_WRITTEN_PROVENANCE`, RE-DECLARED for
 * {@link CUTLINE_DEFAULT_DORMANCY_DAYS}' reason and pinned equal by `screener-cutline-one-owner.test.ts`.
 */
export const CUTLINE_PERSON_WRITTEN_PROVENANCE: readonly string[] = ["manual", "migrated", "seeded-from-sent"];

/**
 * A PERSON CONSENTED TO THIS ADDRESS FOR THIS CLAIM — the gate's `addressLevelConsent` (`rules.ts`)
 * in SQL. A LIST ADDRESS (mail 0150) answers alone, as at the gate: only a brand a person's press
 * consented there, `brandExpr` among its `consented_brands`. Otherwise an enabled allow `sender` rule
 * a person wrote naming it, or a person's contact (NULL predates the column; a
 * person's row outvotes an inferred twin). A domain rule, a promoted rule and an inferred contact are
 * inference, but where `unconfirmedOnly` holds (a row held for want of confirmation alone, mail 0176)
 * an enabled allow `domain` rule a person wrote naming the address's domain is consent too, and so is a
 * promoted one a person's own press stamped (`person_decided_at`, mail 0128; the act's and the AI's never
 * are): the gate's `personDomainConsent`. `senderExpr` is lower-cased.
 */
export function senderHasPersonConsentSql(
  d: Dialect, accountId: string, senderExpr: SQL, brandExpr: SQL, unconfirmedOnly?: SQL,
): SQL {
  const allow = sql`(${sql.join(CUTLINE_ALLOW_DESTINATIONS.map((f) => sql`${f}`), sql`, `)})`;
  const person = sql`(${sql.join(CUTLINE_PERSON_WRITTEN_PROVENANCE.map((p) => sql`${p}`), sql`, `)})`;
  // Such a row's address is a company's own, never at a shared provider, so no shared-provider allow
  // rule (which names nobody) can match its domain here.
  const domainRule = unconfirmedOnly === undefined ? sql`` : sql` or (${unconfirmedOnly} and exists (
      select 1 from rules rpd
       where rpd.account_id = ${d.castUuid(accountId)}
         and rpd.enabled
         and rpd.kind = 'domain'
         and rpd.destination in ${allow}
         and (rpd.provenance in ${person} or (rpd.provenance = 'promoted' and rpd.person_decided_at is not null))
         and ${ruleMatchKeySql(sql`rpd.match`)} = ${d.domainOf(senderExpr)}
    ))`;
  const brand = d.jsonArrayElements(sql`lpb.consented_brands`, "lpe");
  return sql`(case when exists (
      select 1 from list_addresses lpa
       where lpa.account_id = ${d.castUuid(accountId)} and lpa.address = ${senderExpr}
    ) then exists (
      select 1 from list_addresses lpb, ${brand.from}
       where lpb.account_id = ${d.castUuid(accountId)} and lpb.address = ${senderExpr} and ${brand.text} = ${brandExpr}
    ) else (exists (
      select 1 from rules rpc
       where rpc.account_id = ${d.castUuid(accountId)}
         and rpc.enabled
         and rpc.kind = 'sender'
         and rpc.destination in ${allow}
         and rpc.provenance in ${person}
         and ${ruleMatchKeySql(sql`rpc.match`)} = ${senderExpr}
    ) or exists (
      select 1 from contacts cpc
       where cpc.account_id = ${d.castUuid(accountId)}
         and lower(cpc.address) = ${senderExpr}
         and (cpc.source is null or cpc.source = 'person')
    )${domainRule}) end)`;
}

/**
 * DID A PERSON SCREEN THIS SENDER OUT HERE — the automatic unsubscribe pass's licence (UD-R4-03). An
 * enabled `sender`/`domain` rule naming the author, filing to one of `denyFolders`, whose decision a
 * person made (`person_decided_at`) ON THIS ACCOUNT: a person's (not the act's) Screener decision for
 * the rule's own key into a deny folder is on record here. A stamp a profile import carried has no
 * such record, so it licenses nothing. `senderExpr` is lower-cased by the caller; through the dialect.
 */
export function senderScreenedOutByPersonSql(
  d: Dialect, accountExpr: SQL, senderExpr: SQL, denyFolders: readonly string[],
): SQL {
  if (denyFolders.length === 0) return sql`false`;
  const deny = sql`(${sql.join(denyFolders.map((f) => sql`${f}`), sql`, `)})`;
  const key = ruleMatchKeySql(sql`rp.match`);
  return sql`exists (
    select 1 from rules rp
     where rp.account_id = ${accountExpr}
       and rp.enabled
       and rp.person_decided_at is not null
       and rp.destination in ${deny}
       and ${ruleNamesSenderSql(d, { kind: sql`rp.kind`, match: sql`rp.match`, destination: sql`rp.destination` }, senderExpr)}
       and exists (
         select 1 from learning_signals ls
          where ls.account_id = rp.account_id
            and ls.kind = 'screener'
            and ls.triggering_action_id not like ${`${SCREENER_ACT_TRIGGER_PREFIX}%`}
            and ls.destination in ${deny}
            and ((rp.kind = 'sender' and lower(ls.sender_address) = ${key})
              or (rp.kind = 'domain' and lower(ls.sender_domain) = ${key})))
  )`;
}

/**
 * A MAILBOX WHOSE ADDRESS IS THE ACCOUNT'S OWN: neither erased (`erasure_done_at`) nor removed (the
 * tombstone, `disabled` with no stand-down reason; a stood-down mailbox keeps its reason and stays the
 * account's). The ONE definition the router's own test, the rule refusal, the Screener and both
 * surfaces read; {@link mailboxCountsAsOwn} is its twin over a row in hand, `MailboxDTO.addressIsOwn`.
 */
export function mailboxCountsAsOwnSql(m: { status: SQL | AnyColumn; disabledReason: SQL | AnyColumn; erasureDoneAt: SQL | AnyColumn }): SQL {
  return sql`(${m.erasureDoneAt} is null and (${m.status} <> 'disabled' or ${m.disabledReason} is not null))`;
}

/** {@link mailboxCountsAsOwnSql} over a row already read — the same three columns, the same answer. */
export function mailboxCountsAsOwn(m: { status: string; disabledReason: string | null; erasureDoneAt: Date | string | null }): boolean {
  return m.erasureDoneAt === null && (m.status !== "disabled" || m.disabledReason !== null);
}

/**
 * IS THIS SENDER THE ACCOUNT ITSELF — one of its own mailbox addresses ({@link mailboxCountsAsOwnSql}).
 * The account is never one of its own correspondents, so its mail is never a Screener decision: the
 * count leaves it out and the queue's page and the auto-suggest set never list it. The client's twin
 * is `client-engine#ownAddressKeys`, which presents such mail at the gate in the INBOX.
 */
export function senderIsOwnSql(d: Dialect, accountId: string, senderExpr: SQL): SQL {
  const own = mailboxCountsAsOwnSql({ status: sql`mo.status`, disabledReason: sql`mo.disabled_reason`, erasureDoneAt: sql`mo.erasure_done_at` });
  // Read the account's own addresses once for the queue, instead of once per sender.
  // A null address cannot match, just as in the correlated comparison.
  if (d.name === "pg") return sql`coalesce(${senderExpr} in (
    select lower(mo.address) from mailboxes mo
     where mo.account_id = ${d.castUuid(accountId)} and ${own}
  ), false)`;
  return sql`exists (
    select 1 from mailboxes mo
     where mo.account_id = ${d.castUuid(accountId)}
       and lower(mo.address) = ${senderExpr}
       and ${own}
  )`;
}
