import { safeAnchorGroup } from "@trafficflow/core/adapters/drizzle-repo";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { lockThreadStructure, mergeLockedThreads, mailboxes, messages, recordChanges, threads, type LedgerTx, type Tx } from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import {
  asAuthVerdict, conversationJoinVerdict, counterpartyEvidence, isSentFolderOf,
  MAX_THREAD_PARTICIPANTS, mergeCounterpartyEvidence,
  sentReplyParents, silentLogger,
  type ConversationJoinFacts, type CounterpartyEvidence, type FoldThread, type Logger, type ParsedAddressHeaders,
} from "@trafficflow/core/mail";

/* THE THREAD-JOIN HEAL — the deferred merge for a conversation a forward SPLIT. `thread-backfill.ts`
 * heals thread IDENTITY (`thread_id IS NULL`) and `thread-subject-heal.ts` heals NAMES; both assume the
 * header chain unites a conversation. A forward carries no `In-Reply-To`/`References`, so two disjoint
 * chains render as two threads though every row was threaded right. The joining evidence accumulates and
 * completes only when the counterparty appears on BOTH chains — an evidence-complete MERGE
 * (`conversationJoinVerdict` in packages/core), performed exactly as `ThreadService.merge` performs the
 * user's own: rows reassigned onto the survivor, the emptied thread deleted, the change log told. The
 * SURVIVOR is the cited parent’s thread for a sent reply, otherwise the oldest thread. Deleting the absorbed `root_message_id_header` can
 * let a rare later out-of-order arrival re-split, re-merged next run. Keyset over account and subject;
 * data locks first, the `recordChanges` seq lock LAST (`ThreadResolution.changes`' deadlock-free order). */

/** Duplicate-subject groups examined per invocation — the run's hard budget. */
export const THREAD_JOIN_HEAL_MAX_GROUPS = 200;

/** Index entries read per server pass, including subjects that have no split. */
export const THREAD_JOIN_HEAL_MAX_SEEDS = 2_000;

/** Threads examined per group. Beyond this the group is logged and left alone — a subject
 * shared by dozens of threads is a newsletter or a ticket queue, not one split conversation. */
export const THREAD_JOIN_HEAL_MAX_THREADS_PER_GROUP = 12;

/** Messages sampled per thread for dates/subjects/correspondents. Enough to see every
 * participant of any human conversation; a cap so a notification-scale thread costs one page. */
export const THREAD_JOIN_HEAL_MAX_MESSAGES_PER_THREAD = 500;

/**
 * An address participating (author or recipient) in at least this many of the account's threads is
 * DISQUALIFIED as a join witness: its presence on both sides is treated like one of the account's own
 * addresses — no evidence. The threshold was cut from a measured distribution: in a decade-scale account
 * the holder's FORMER identities (imported history, not mailbox rows), frequent correspondents and
 * notification senders measure in the hundreds-to-thousands of threads, while a genuine conversation-scale
 * correspondent sits far below 200 — and a promiscuous witness has thousands of subject-collision chances
 * per 14-day window, the false-merge tail the minus-self guard starves. One-sided by design: a true split
 * whose only shared correspondent is super-frequent stays split (recoverable); a false merge has no undo.
 */
export const THREAD_JOIN_WITNESS_SPREAD_MAX = 200;

/** Where one invocation stopped — hand it back in to continue instead of rescanning. */
export interface ThreadJoinHealCursor { accountId: string; subject: string; threadId?: string }

export interface ThreadJoinHealDeps {
  db: Tx;
  /** False ⇒ dry run: derive facts, take verdicts, log, write nothing. */
  apply: boolean;
  /** Restrict to one account (the sync-cycle caller); absent ⇒ fleet-wide (the runner). */
  accountId?: string;
  log?: Logger;
  maxGroups?: number;
  now?: () => Date;
  /** TEST SEAM: awaited before each merge attempt, so a test can commit a competing write in
   * the window between the facts read and the transaction — the race the locked-row reads
   * exist for. Production callers never pass it. */
  beforeMergeAttempt?: () => Promise<void> | void;
  /** Hears a group's second failure before it is counted and passed — the worker's runner, which
   *  announces a database connection fault for the shard; the walk goes on either way. */
  noteFault?: (err: unknown) => void;
  /**
   * Resume AFTER this group. Without it a capped run's successor rescans from the top, and a
   * group whose verdict is "no" never leaves the candidate predicate — so a caller looping on
   * `capped` alone would walk the same refusals for ever. Every caller threads `result.cursor`
   * through: the one-shot runner, the desktop drain and the cycle tail (`thread-join-heal-walk.ts`).
   */
  cursor?: ThreadJoinHealCursor;
  /**
   * The caller's clock: true ⇒ stop before the next group (`cut`). Asked only while another group
   * remains, never before the first; a group, its merge included, is never split.
   */
  until?: () => boolean;
  /**
   * The caller's memo of each account's addresses at or over {@link THREAD_JOIN_WITNESS_SPREAD_MAX},
   * keyed by account id: read when absent and stored, else used as is. The cycle tail's walk hands one
   * across an account's slices, so the account-wide witness read runs once per walk, not once per slice.
   * Absent ⇒ read once per call.
   */
  widespread?: Map<string, ReadonlySet<string>>;
}

export interface ThreadJoinHealResult {
  /** Duplicate-subject groups the pre-filter surfaced and the pass examined. */
  groupsScanned: number;
  /** Threads absorbed into an older sibling (dry run: would be). */
  merged: number;
  /** Messages moved onto a surviving thread (dry run: would be). */
  messagesMoved: number;
  /** Groups permanently declined this run: over the per-group thread bound. */
  skipped: number;
  /**
   * Groups whose merge TRANSACTION failed TWICE — once, and once more on the in-run retry. A single
   * failure is usually a user merge/delete racing the pass (nothing committed either way), resolved by the
   * immediate re-read-and-retry; this counter names the persistent case, left for the NEXT walk. Counted
   * APART from `skipped` (an over-bound group is a permanent refusal, not a failure), and deliberately NOT
   * a reason to reset the forward cursor: a deterministic poison group that reset the walk would pin every
   * future run to the leading page and starve the tail. The in-run retry covers transients, the wrap-around
   * retries the rest.
   */
  failed: number;
  /**
   * Pairs refused because the only address they shared was one a SENDER named in a `To`/`Cc`.
   * Counted apart from the other refusals: this is the graft attempt, and a rising count on one
   * account is worth reading.
   */
  refusedUncorroborated: number;
  /** True ⇒ the group or scan budget ran out; resume from `cursor`. */
  capped: boolean;
  /** True ⇒ the caller's clock (`until`) stopped the walk with groups left; resume from `cursor`. */
  cut: boolean;
  /** The last group examined — the resume point for a follow-on invocation. */
  cursor: ThreadJoinHealCursor | null;
}

interface ThreadFacts extends ConversationJoinFacts {
  opening: string;
  id: string;
}

/** One duplicate-name group of the page: its size, and its thread ids when within the bound. */
interface Group { account_id: string; subject: string; n: number; ids: string[]; threadId?: string }

function decodeThreadSeeds(rows: unknown[][]): { groups: Group[]; end: ThreadJoinHealCursor | null } {
  const groups: Array<{ position: number; group: Group }> = [];
  let end: ThreadJoinHealCursor | null = null;
  for (const [account, subject, id, position, threadIds] of rows) {
    const at = { accountId: String(account), subject: String(subject), threadId: String(id) };
    const ids = (threadIds as string[]).map(String);
    if (ids.length > 1 && ids[0] === at.threadId) {
      groups.push({ position: Number(position), group: { account_id: at.accountId, subject: at.subject, threadId: at.threadId, n: ids.length, ids } });
    }
    if (Number(position) === THREAD_JOIN_HEAL_MAX_SEEDS) end = at;
  }
  return { groups: groups.sort((a, b) => a.position - b.position).map(({ group }) => group), end };
}

async function deviceThreadGroups(
  db: Tx, accountId: string | undefined, cursor: ThreadJoinHealCursor | null, limit: number,
): Promise<Group[]> {
  const d = dialect(db);
  const own = accountId === undefined ? sql`true` : sql`account_id = ${accountId}`;
  const after = cursor === null ? sql`true`
    : sql`(account_id, subject) > (${d.castUuid(cursor.accountId)}, ${cursor.subject})`;
  const rows = await d.exec(db, sql`
    select g.account_id, g.subject, g.n, t.id
    from (
      select account_id, subject, count(*) as n
      from ${threads}
      where ${own} and ${after}
      group by account_id, subject
      having count(*) > 1
      order by account_id, subject
      limit ${limit}
    ) g
    left join ${threads} t on t.account_id = g.account_id and t.subject = g.subject
      and g.n <= ${THREAD_JOIN_HEAL_MAX_THREADS_PER_GROUP}
      and ${accountId === undefined ? sql`true` : sql`t.account_id = ${accountId}`}
    order by g.account_id, g.subject, t.id
  `);
  const groups: Group[] = [];
  for (const [account, name, size, id] of rows) {
    const accountId = String(account);
    const subject = String(name);
    let group = groups[groups.length - 1];
    if (!group || group.account_id !== accountId || group.subject !== subject) {
      group = { account_id: accountId, subject, n: Number(size), ids: [] };
      groups.push(group);
    }
    if (id !== null && id !== undefined) group.ids.push(String(id));
  }
  return groups;
}

export async function threadJoinHealPass(deps: ThreadJoinHealDeps): Promise<ThreadJoinHealResult> {
  const { db, apply } = deps;
  const log = deps.log ?? silentLogger;
  const now = deps.now ?? (() => new Date());
  const maxGroups = Math.min(deps.maxGroups ?? THREAD_JOIN_HEAL_MAX_GROUPS, THREAD_JOIN_HEAL_MAX_GROUPS);

  const result: ThreadJoinHealResult = { groupsScanned: 0, merged: 0, messagesMoved: 0, skipped: 0, failed: 0, refusedUncorroborated: 0, capped: false, cut: false, cursor: null };
  const selfByAccount = new Map<string, Set<string>>();
  let cursor: ThreadJoinHealCursor | null = deps.cursor ?? null;
  /** The clock, asked only once a group has been examined and another remains. */
  const outOfTime = (): boolean => {
    if (result.groupsScanned === 0 || !deps.until?.()) return false;
    result.cut = true;
    return true;
  };

  walk: while (result.groupsScanned < maxGroups) {
    if (outOfTime()) break;
    // Only threads sharing their stored subject enter the repair. The verdict still derives
    // the conversation from messages, and a thread renamed by the user leaves its old group.
    const d = dialect(db);
    const limit = Math.min(50, maxGroups - result.groupsScanned);
    const seeds = await d.threadJoinSeeds(db, {
      table: sql`${threads}`, accountId: deps.accountId, cursor,
      seedLimit: THREAD_JOIN_HEAL_MAX_SEEDS, threadLimit: THREAD_JOIN_HEAL_MAX_THREADS_PER_GROUP + 1,
    });
    const page = seeds === null
      ? { groups: await deviceThreadGroups(db, deps.accountId, cursor, limit), end: null }
      : decodeThreadSeeds(seeds);
    const groups = seeds === null ? page.groups : page.groups.slice(0, maxGroups - result.groupsScanned);

    for (const group of groups) {
      if (outOfTime()) break walk;
      // Set before the group is examined, so a cut resumes right after it.
      cursor = {
        accountId: group.account_id, subject: group.subject,
        ...(group.threadId === undefined ? {} : { threadId: group.threadId }),
      };
      result.cursor = cursor;
      result.groupsScanned += 1;

      if (group.n > THREAD_JOIN_HEAL_MAX_THREADS_PER_GROUP) {
        // No subject on any line here: it is user content the log census deny-lists anyway,
        // and the thread ids are enough to find it in the database.
        log.warn("thread_join_heal_group_over_bound", {
          accountId: group.account_id, considered: group.n,
          reason: "a subject shared this widely is a mailing pattern, not one split conversation",
        });
        result.skipped += 1;
        continue;
      }
      if (group.ids.length < 2) continue;

      let self = selfByAccount.get(group.account_id);
      if (!self) {
        const own = await db.select({ address: mailboxes.address }).from(mailboxes)
          .where(eq(mailboxes.accountId, group.account_id));
        // Every address the account has EVER synced under counts as self, disconnected ones
        // included — mail to a former address still says only "both threads involve this
        // account", which is true of every pair and proves nothing.
        self = new Set(own.map((m) => m.address.toLowerCase()));

        let widespread = deps.widespread?.get(group.account_id);
        if (!widespread) {
          // AND every address too widespread in the account to witness anything. The mailbox rows are not
          // the whole disqualified set: an imported history carries the account holder's FORMER identities
          // (not mailbox rows), and an overlap consisting only of mail involving an old address is the
          // false-merge machine the verdict's minus-self guard exists to starve ("Re: Rechnung" from two
          // unrelated vendors to one old address, inside the window, would merge). Measured over author AND
          // recipient sides (the risk is the same either way — see the threshold constant for the
          // distribution). This only ever REMOVES evidence: it can starve a true join into staying split
          // (recoverable), never forge one.
          /* THE TWO ADDRESS BAGS AS SEPARATE ARMS, rather than one over their concatenation.
           *
           * This read the elements of `to_addresses || cc_addresses` — a server-side document
           * concatenation with no equivalent on the device store, where `||` is STRING joining and
           * would have produced two JSON texts glued together and then parsed as one, which is not
           * an error and not the right answer either. The elements of `a || b` are the elements of
           * `a` followed by those of `b`, and this feeds a `count(distinct thread_id)` grouped by
           * address, so a second union arm is the same set and the order was never read.
           */
          const to = d.jsonArrayElements(sql`m.to_addresses`, "xto");
          const cc = d.jsonArrayElements(sql`m.cc_addresses`, "xcc");
          const spread = await d.exec(db, sql`
            select addr from (
              select addr, count(distinct thread_id) as spread from (
                select thread_id, lower(from_address) as addr
                from ${messages}
                where account_id = ${group.account_id} and from_address <> ''
                union all
                select m.thread_id, lower(${to.value}->>'address')
                from ${messages} m, ${to.from}
                where m.account_id = ${group.account_id}
                union all
                select m.thread_id, lower(${cc.value}->>'address')
                from ${messages} m, ${cc.from}
                where m.account_id = ${group.account_id}
              ) participant
              where addr is not null and addr <> ''
              group by addr
            ) freq
            where spread >= ${THREAD_JOIN_WITNESS_SPREAD_MAX}
          `);
          const found = new Set<string>();
          for (const r of spread) found.add(String(r[0]));
          widespread = found;
          deps.widespread?.set(group.account_id, widespread);
        }
        for (const a of widespread) self.add(a);
        selfByAccount.set(group.account_id, self);
      }

      const facts: ThreadFacts[] = [];
      for (const id of group.ids) {
        const f = await threadFactsOf(db, group.account_id, id);
        if (f) facts.push({ ...f, id });
      }
      if (facts.length < 2) continue;
      facts.sort((a, b) => a.firstMessageAt!.getTime() - b.firstMessageAt!.getTime());

      // An explicit sent reply belongs to the thread containing its parent, even
      // when an unrelated, older conversation shares this subject and correspondent.
      const openings = facts.map((f) => f.opening);
      const parents = await sentReplyParents(db, group.account_id, openings);
      const targets = new Set(parents.values());
      const direct = facts.find((f) => targets.has(f.id));

      // Without a direct link the oldest thread survives. Judge siblings against the running
      // union of what has (or would have) merged so far, because after B joins A, C's overlap
      // with the conversation includes what B brought.
      const target = direct ?? facts[0]!;
      const running: ThreadFacts = { ...target, correspondents: new Map(target.correspondents) };
      const absorb: ThreadFacts[] = [];
      for (const candidate of facts) {
        if (candidate === target) continue;
        if (direct) {
          if (parents.get(candidate.id) === direct.id) absorb.push(candidate);
          continue;
        }
        const verdict = conversationJoinVerdict(running, candidate, self);
        // `verdict` is "join" or the refusing guard's name; the counterparty overlap (mail
        // addresses) deliberately stays out of the log — the ids point at the evidence.
        log.info(apply ? "thread_join_heal_verdict" : "thread_join_heal_verdict_dry", {
          accountId: group.account_id, threadId: target.id, candidateThreadId: candidate.id,
          verdict: verdict.join ? "join" : verdict.reason,
        });
        if (!verdict.join) {
          if (verdict.reason === "uncorroborated-overlap") result.refusedUncorroborated += 1;
          continue;
        }
        absorb.push(candidate);
        mergeCounterpartyEvidence(
          running.correspondents as Map<string, CounterpartyEvidence>, candidate.correspondents,
        );
        if (candidate.lastMessageAt && (!running.lastMessageAt
          || candidate.lastMessageAt.getTime() > running.lastMessageAt.getTime())) {
          running.lastMessageAt = candidate.lastMessageAt;
        }
      }
      if (absorb.length === 0) continue;

      if (!apply) {
        result.merged += absorb.length;
        continue;
      }

      const mergeOnce = (): Promise<number | null> => db.transaction(async (tx) => {
          await lockThreadStructure(tx as Tx, group.account_id);
          // Recheck the subject before accepting a verdict made outside the transaction.
          // Keep these locks through the move so a concurrent rename cannot invalidate it.
          const lockedRows: Pick<FoldThread, "id" | "subject">[] = await dialect(db).forUpdate(tx.select({
            id: threads.id, subject: threads.subject,
          }).from(threads)
            .where(and(
              inArray(threads.id, [target.id, ...absorb.map((s) => s.id)]),
              eq(threads.accountId, group.account_id),
            )).orderBy(asc(threads.id)));
          if (lockedRows.length !== absorb.length + 1) return null;
          if (!await safeAnchorGroup(tx as Tx, group.account_id, lockedRows.map(row => row.id))) return null;
          if (lockedRows.some((r) => r.subject !== group.subject)) return null;

          if (direct) {
            const current = await sentReplyParents(tx as Tx, group.account_id, openings);
            if (absorb.some((source) => current.get(source.id) !== target.id)) return null;
          }

          // EVERY message row moves — the FK demands the absorbed thread be empty before its
          // DELETE — but only LIVING rows are announced. A soft-deleted row's tombstone already
          // reached every mirror as an `op: "delete"`, and `getChanges` materializes an update
          // without consulting `deleted_at`, so announcing the move would resurrect deleted
          // mail on every client. The row moves silently; it stays deleted either way.
          const result = await mergeLockedThreads(tx as Tx, group.account_id, target.id, absorb.map(s => s.id), {
            automatic: true, now: now(), participantLimit: MAX_THREAD_PARTICIPANTS,
          });
          if (!result) throw new Error("A repair merge cannot be deferred");
          await recordChanges(tx as LedgerTx, result.changes.map(c => ({ ...c, accountId: group.account_id, meta: null })));
          return result.moved;
        });

      // ONE in-run retry before a group is declared failed. The usual failure is another
      // writer racing this group — a user merge committing mid-flight, an ingest landing a
      // fresh message or draft on a source thread between the repoint and the DELETE — and
      // the transaction re-reads every row it touches, so an immediate second attempt sees
      // the settled state and usually succeeds. A group that fails BOTH attempts is the
      // persistent case: counted in `failed`, logged at error, and left for the next walk —
      // which the callers' forward cursor guarantees comes back around, so a poison group can
      // be seen in the log without ever pinning the walk to its page.
      let moved: number | null = -1;
      try {
        if (deps.beforeMergeAttempt) await deps.beforeMergeAttempt();
        moved = await mergeOnce();
      } catch (err) {
        log.warn("thread_join_heal_group_retrying", {
          accountId: group.account_id, threadId: target.id, err,
          reason: "nothing committed; one immediate retry against the re-read rows",
        });
        try {
          moved = await mergeOnce();
        } catch (err2) {
          deps.noteFault?.(err2);
          result.failed += 1;
          log.error("thread_join_heal_group_failed", {
            accountId: group.account_id, threadId: target.id, err: err2,
            reason: "nothing of this group committed in either attempt; the forward cursor " +
              "walks on, and the group is re-evaluated when the walk comes back around",
          });
        }
      }
      // EXPLICIT, because `null >= 0` is TRUE in JavaScript: a skipped group read through the old
      // comparison would have been counted as a merge of nothing.
      if (moved === null) {
        result.skipped += 1;
        log.info("thread_join_heal_subject_changed", {
          accountId: group.account_id, threadId: target.id,
          reason: "the evidence for joining these threads changed while the merge was being " +
            "taken, so nothing was merged; the next walk re-groups them as they now are",
        });
      } else if (moved >= 0) {
        result.merged += absorb.length;
        result.messagesMoved += moved;
        log.info("thread_join_heal_merged", {
          accountId: group.account_id, threadId: target.id, merged: absorb.length,
          // The absorbed ids are on this run's "join" verdict lines.
          moved,
        });
      }

      if (result.groupsScanned >= maxGroups) break;
    }
    if (seeds !== null) {
      if (page.end !== null && result.groupsScanned < maxGroups) {
        result.cursor = page.end;
        result.capped = true;
      }
      break;
    }
    if (groups.length < limit) break;
  }

  // Only meaningful when the budget, not the candidate set, ended the walk.
  result.capped ||= result.groupsScanned >= maxGroups;
  log.info(apply ? "thread_join_heal_complete" : "thread_join_heal_dry_complete", {
    ...(deps.accountId ? { accountId: deps.accountId } : {}),
    scanned: result.groupsScanned, merged: result.merged, moved: result.messagesMoved,
    skipped: result.skipped, failed: result.failed,
    refusedUncorroborated: result.refusedUncorroborated, capped: result.capped,
  });
  return result;
}

/**
 * One thread's join facts, derived from its LIVING messages — a soft-deleted row (`deleted_at`) is out of
 * every living view and must not drive a merge; `null` ⇒ no dated living messages, ineligible. The dates
 * are EXACT (one aggregate over the thread), never sampled: `lastMessageAt` is what the window guard
 * measures and what the merge writes onto the survivor, and a sampled value from an ascending page would
 * miss every row past the cap (rejecting a valid recent join, or dragging an active conversation
 * backwards). Only the CORRESPONDENT set is sampled ({@link THREAD_JOIN_HEAL_MAX_MESSAGES_PER_THREAD}
 * oldest living rows): it is evidence, a miss only starves a join, and participants appear long before the cap.
 */
async function threadFactsOf(db: Tx, accountId: string, threadId: string): Promise<Omit<ThreadFacts, "id"> | null> {
  // The account first: the only index holding `thread_id` leads with it (no skip scan).
  const living = and(eq(messages.accountId, accountId), eq(messages.threadId, threadId), sql`${messages.deletedAt} is null`);

  const first = await db.select({ id: messages.id, subject: messages.subject, date: messages.date })
    .from(messages)
    .where(living)
    // NULLS LAST so an undated straggler can never masquerade as the thread's first message.
    .orderBy(sql`${messages.date} asc nulls last`, asc(messages.createdAt))
    .limit(1);
  if (first.length === 0 || first[0]!.date === null) return null;

  const agg = await db.select({ last: sql<Date | null>`max(${messages.date})` })
    .from(messages).where(living);
  const lastMessageAt = agg[0]?.last ? new Date(agg[0].last) : first[0]!.date;

  const page = await db.select({
    from: messages.fromAddress, to: messages.toAddresses, cc: messages.ccAddresses,
    locator: messages.nativeLocator, authVerdict: messages.authVerdict, sentFolder: mailboxes.sentFolder,
  }).from(messages)
    .leftJoin(mailboxes, and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, accountId)))
    .where(living)
    .orderBy(sql`${messages.date} asc nulls last`, asc(messages.createdAt))
    .limit(THREAD_JOIN_HEAL_MAX_MESSAGES_PER_THREAD);

  // WHO put each address on this conversation, not merely that it appears — `sender-headers.ts`
  // carries the rule. `ownAuthored` reads the SERVER's own locator: a message the mailbox filed
  // in Sent (by name, or the folder the attach recorded) is one we wrote, so its recipients are our record of who we write to. The `From`
  // header is never asked, because a sender writes it — and `auth_verdict` is what the sending
  // side said about that header, so a message whose own provider called the author forged
  // contributes a claim rather than a correspondent.
  const correspondents = counterpartyEvidence(page.map((m) => ({
    ownAuthored: isSentFolderOf((m.locator as { folder?: string } | null)?.folder ?? "", m.sentFolder),
    from: m.from,
    authVerdict: asAuthVerdict(m.authVerdict),
    recipients: [
      ...((m.to as ParsedAddressHeaders["to"] | null) ?? []),
      ...((m.cc as ParsedAddressHeaders["cc"] | null) ?? []),
    ].map((p) => p.address),
  })));

  return {
    opening: first[0]!.id,
    firstMessageAt: first[0]!.date,
    lastMessageAt,
    firstMessageSubject: first[0]!.subject,
    correspondents,
  };
}
