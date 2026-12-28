import {
  box,
  citationDataFailure,
  citationPage,
  citationSampleFilter,
  citationWork,
  headerLookup,
  indexLetters,
  live,
  messageBatch,
  PAGE,
  postponeCitations,
  queueCitations,
  type CitationLetter,
  type CitationAttempt,
} from "./thread-citations.js";
import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import {
  accountPass,
  type PassMarks,
  hasThreadCleanup,
  readPassProgress,
  threadRepairSettled,
  writePassProgress,
} from "./pass-progress.js";
import {
  assertThreadStructure,
  cleanupRetiredThreads,
  lockThreadStructure,
  threadAccount,
  mergeLockedThreads,
  mergeDirectReplies,
  type ThreadMove,
} from "./thread-merge.js";
import {
  mailboxes,
  messageBodies,
  messages,
  threads,
  messageThreadCitations as citations,
} from "./schema-mail.js";
import { notFailedAuthSql } from "./own-mail.js";
import { recordChanges, type LedgerTx, type Tx } from "./change-log.js";
import { dialect, pgOnly } from "./dialect/index.js";

const INLINE_ROWS = 500;
// Letters whose headers one statement reads, so that a cold read stays far below the statement limit.
const SAMPLE_ROWS = 500;
// Backfill can call the resolver once per message inside one transaction.
const inlineRemaining = new WeakMap<Tx, number>();

async function limitRepairStatements(tx: Tx) {
  if (dialect(tx).name === "pg") await tx.execute(pgOnly(sql`set local statement_timeout = '2s'`));
}

type RepairStep = "cursor" | "lock" | "roots" | "reverse" | "headers"
  | "parentLookup" | "parentAnchor" | "upsert" | "members" | "updateThread" | "attach"
  | "directCopies" | "directChildren" | "copies" | "copyHeaders" | "copyMembers"
  | "hubIndex" | "hubProgress" | "hubSample" | "hubGroups" | "verdictPage" | "higherParents"
  | "merge" | "dependents" | "admissions" | "refusal"
  | "changes" | "citations" | "cleanup" | "commit";
type ReportStep = (step: RepairStep) => void;

interface Cursor {
  after?: string;
  root?: string;
  pending?: string[];
  scanned?: boolean;
}
function decode(cursor: string | null): Cursor {
  return cursor === null ? {} : (JSON.parse(cursor) as Cursor);
}

// Read the unique account/root index in order. A limit on *matches* alone
// can spend the whole statement looking for one split in a quiet account.
async function anchorPage(tx: Tx, accountId: string, cursor: Cursor, ids: string[]) {
  const limit = 256;
  const rows = await tx
    .select({
      root: threads.rootMessageIdHeader,
      matches: pgOnly(sql<string[]>`array(
        select m.id from messages m
        join mailboxes b on b.account_id = m.account_id and b.id = m.mailbox_id
        where m.account_id = ${threadAccount(tx, accountId)} and m.message_id_header = threads.root_message_id_header
          and m.thread_id <> threads.id and m.deleted_at is null and b.erased_at is null
          ${cursor.after ? sql`and threads.id > ${cursor.after}` : sql``}
        limit ${PAGE}
      )`),
    })
    .from(threads)
    .where(and(
      eq(threads.accountId, threadAccount(tx, accountId)),
      cursor.root === undefined ? sql`${threads.rootMessageIdHeader} is not null` : gt(threads.rootMessageIdHeader, cursor.root),
    ))
    .orderBy(asc(threads.rootMessageIdHeader))
    .limit(limit);
  let scanned = 0;
  for (const row of rows) {
    // Keep all copies together. The old id seek excludes finished roots
    // inside the probe, so it cannot force an unbounded index walk.
    if (ids.length + row.matches.length > PAGE) break;
    ids.push(...row.matches);
    cursor.root = row.root!;
    scanned++;
    if (ids.length === PAGE) break;
  }
  cursor.scanned = scanned === rows.length && rows.length < limit && ids.length < PAGE;
  return scanned;
}

async function enqueue(tx: Tx, accountId: string, ...ids: string[]) {
  const pass = accountPass("thread_anchors", accountId);
  const marks = await readPassProgress(tx, pass);
  const cursor = decode(marks.cursor);
  if (marks.doneAt) cursor.scanned = true;
  cursor.pending = [...new Set([...(cursor.pending ?? []), ...ids])];
  // Keep the anchor seek too. Continuations can include non-root links
  // that restarting an anchor scan would never rediscover.
  await writePassProgress(tx, pass, {
    cursor: JSON.stringify(cursor),
    doneAt: null,
    requestedAt: new Date(),
  });
}

async function pairs(tx: Tx, accountId: string, scope: { messages: string[] } | { threads: string[] }) {
  const batch = "messages" in scope ? messageBatch(tx, accountId, scope.messages) : undefined;
  return tx
    .select({
      id: messages.id,
      own: messages.messageIdHeader,
      target: messages.threadId,
      source: sql<string>`${threads.id}`.as("anchor_thread"),
      from: messages.fromAddress,
      trusted: notFailedAuthSql(messages),
    })
    .from(batch?.source ?? messages)
    .innerJoin(mailboxes, box(accountId))
    .innerJoin(
      threads,
      and(
        eq(threads.accountId, threadAccount(tx, accountId)),
        eq(threads.rootMessageIdHeader, messages.messageIdHeader),
      ),
    )
    .where(
      and(
        live(tx, accountId),
        ne(messages.threadId, threads.id),
        "messages" in scope
          ? batch?.filter
          : and(inArray(threads.id, scope.threads), inArray(messages.threadId, scope.threads)),
      ),
    );
}

type Pair = Awaited<ReturnType<typeof pairs>>[number] & { child?: string };

/** A reverse lookup always follows the citing row, including after a manual merge. */
async function reversePairs(tx: Tx, accountId: string, ids: string[], after?: string): Promise<Pair[]> {
  // Keep the parent page on the outside of the lookup. On Postgres an
  // unrestricted sorted join can scan the account's entire index for each
  // missing header. SQLite flattens the same lookup into an indexed join.
  const batch = messageBatch(tx, accountId, ids);
  const pg = dialect(tx).name === "pg";
  const match = sql`c.cited_id = ${messages.messageIdHeader} and child.thread_id <> ${messages.threadId}`;
  const children = sql`
    select c.message_id, c.cited_id, child.thread_id
    from message_thread_citations c
    join messages child on child.id = c.message_id and child.account_id = ${threadAccount(tx, accountId)}
    join mailboxes mb on mb.id = child.mailbox_id and mb.account_id = ${accountId}
    where c.account_id = ${threadAccount(tx, accountId)} and child.deleted_at is null and mb.erased_at is null
    ${after ? sql`and c.message_id > ${after}` : sql``}
    ${pg ? sql`and ${match} order by c.message_id limit ${PAGE + 1}` : sql``}`;
  const rows = await tx
    .select({
      id: messages.id,
      own: messages.messageIdHeader,
      target: messages.threadId,
      from: messages.fromAddress,
      trusted: notFailedAuthSql(messages),
      source: sql<string>`hit.thread_id`.as("citing_thread"),
      child: sql<string>`hit.message_id`.as("citing_id"),
    })
    .from(batch.source)
    .innerJoin(mailboxes, box(accountId))
    .innerJoin(
      pg ? sql`lateral (${children}) hit` : sql`(${children}) hit`,
      pg
        ? sql`true`
        : sql`hit.cited_id = ${messages.messageIdHeader} and hit.thread_id <> ${messages.threadId}`,
    )
    .where(and(live(tx, accountId), batch.filter))
    // A stable parent key avoids comparing header strings under different collations.
    .orderBy(asc(messages.id), sql`hit.message_id`)
    .limit(PAGE + 1);
  if (rows.length > PAGE) {
    const next = rows.pop()!;
    const last = rows.at(-1)!;
    // The extra row locates the first unfinished parent, even across a gap
    // of parents with no hits. Never enqueue an already exhausted prefix.
    await queueCitations(
      tx,
      accountId,
      ids
        .filter((id) => id >= next.id)
        .map((id) => ({
          id,
          child: id === last.id ? last.child : "",
        })),
    );
  }
  return rows;
}
const domain = (sender: string) =>
  sender
    .slice(sender.lastIndexOf("@") + 1)
    .trim()
    .toLowerCase();

/** Core supplies the very same parser and Sent rules used for forward resolution. */
export function threadAnchorResolver({
  candidatesOf,
  sentCounterparty,
  participantLimit,
  resolveMissing,
}: {
  resolveMissing: (
    tx: Tx,
    accountId: string,
    row: CitationLetter,
    step?: ReportStep,
  ) => Promise<
    {
      entityType: "thread" | "message" | "draft" | "rule";
      entityId: string;
      op: "create" | "update" | "delete";
    }[]
  >;
  candidatesOf: (own: string | null, reply: unknown, refs: unknown) => string[];
  sentCounterparty: (
    folder: string,
    recorded: string | null,
    to: unknown,
    cc: unknown,
    sender: string,
  ) => boolean;
  participantLimit: number;
}) {
  /** Compatibility for an old anchor with no indexed proof during upgrade.
   * Limit the account in message order before touching bodies. Look up each body
   * by message id so the planner cannot scan a tenant's headers for a rare hit.
   * Read the headers in parts: they mostly come from disk, and one read of
   * the whole window can outlast the statement limit on a large mailbox. */
  async function readSample(tx: Tx, accountId: string, only: string | null, marks: PassMarks) {
    const d = dialect(tx);
    const reply = d.jsonGet(sql`b.headers`, "in-reply-to");
    const refs = d.jsonGet(sql`b.headers`, "references");
    const needle = JSON.stringify(only).slice(1, -1);
    const contains = (field: typeof reply) =>
      d.name === "pg" ? pgOnly(sql`strpos(${field}::text, ${needle}) > 0`) : sql`instr(${field}, ${needle}) > 0`;
    const recent = await d.exec(
      tx,
      sql`
      select recent.id, recent.thread_id, recent.from_address, recent.message_id_header
      from (
        select id, mailbox_id, thread_id, from_address, message_id_header, date, created_at, updated_at
        from messages where account_id = ${threadAccount(tx, accountId)} and deleted_at is null
        order by date desc nulls last, id desc limit 2000
      ) recent
      join mailboxes mb on mb.id = recent.mailbox_id and mb.account_id = ${accountId} and mb.erased_at is null
      where recent.thread_id is not null
        ${citationSampleFilter(tx, marks)}`,
    );
    const letters = new Map(recent.map(([id, ...letter]) => [String(id), letter]));
    const citations = new Map<string, { thread: string; from: string }[]>();
    for (let i = 0; i < recent.length; i += SAMPLE_ROWS) {
      const ids = JSON.stringify(recent.slice(i, i + SAMPLE_ROWS).map(([id]) => id));
      const page =
        d.name === "pg"
          ? pgOnly(sql`(select value::uuid as value from jsonb_array_elements_text(${ids}::jsonb) offset 0) page
            cross join lateral (select headers from message_bodies
              where message_id = page.value and account_id = ${threadAccount(tx, accountId)} limit 1) b`)
          : sql`json_each(${ids}) page
            cross join message_bodies b on b.message_id = page.value and b.account_id = ${accountId}`;
      const rows = await d.exec(
        tx,
        sql`select page.value, ${reply} as reply, ${refs} as refs from ${page}
          ${only ? sql`where ${contains(reply)} or ${contains(refs)}` : sql``}`,
      );
      for (const [letter, replyIds, references] of rows) {
        const [thread, from, own] = letters.get(String(letter))!;
        const citation = { thread: String(thread), from: String(from) };
        for (const id of candidatesOf(own as string | null, replyIds, references)) {
          const list = citations.get(id) ?? [];
          list.push(citation);
          citations.set(id, list);
        }
      }
    }
    return citations;
  }

  function hubCheck(tx: Tx, accountId: string, seeds: Pair[], step?: ReportStep) {
    const moved = new Map<string, string>();
    // All ordinary links share one indexed read. Collapse large fanouts on the server
    // to at most one row per outside conversation, stopping at the first unsafe count.
    async function readIndexed() {
      step?.("hubIndex");
      const own = [...new Set(seeds.flatMap((seed) => (seed.own ? [seed.own] : [])))];
      return tx
        .select({ own: citations.citedId, thread: messages.threadId, from: messages.fromAddress })
        .from(citations)
        .innerJoin(messages, eq(messages.id, citations.messageId))
        .innerJoin(mailboxes, box(accountId))
        .where(
          and(
            live(tx, accountId),
            eq(citations.accountId, threadAccount(tx, accountId)),
            inArray(citations.citedId, own),
          ),
        )
        .limit(PAGE + 1);
    }
    let indexed: ReturnType<typeof readIndexed> | undefined;
    let progress: PassMarks | undefined;
    let sample: ReturnType<typeof readSample> | undefined;
    async function isHub(pair: Pair) {
      if (!pair.own || !pair.target) return false;
      const citing = new Set<string>();
      const parentDomain = domain(pair.from);
      const current = (thread: string) => {
        while (moved.has(thread)) thread = moved.get(thread)!;
        return thread;
      };
      const outside = (id: string, from: string) => {
        const thread = current(id);
        if (thread === pair.source || thread === pair.target) return false;
        citing.add(thread);
        return citing.size > 20 || domain(from) !== parentDomain;
      };
      const rows = await (indexed ??= readIndexed());
      const relevant = rows.filter((r) => r.own === pair.own);
      if (!pair.child && !relevant.some((r) => r.thread === pair.source)) {
        step?.("hubProgress");
        progress ??= await readPassProgress(tx, accountPass("thread_citations", accountId));
        if (!progress.doneAt) {
          step?.("hubSample");
          sample ??= readSample(tx, accountId, seeds.length === 1 ? pair.own : null, progress);
          for (const row of (await sample).get(pair.own) ?? [])
            if (outside(row.thread, row.from)) return true;
        }
      }
      if (rows.length <= PAGE) return relevant.some((r) => r.thread && outside(r.thread, r.from));
      const suffix = "@" + parentDomain;
      const sender = sql`lower(trim(${messages.fromAddress}))`;
      const tail =
        dialect(tx).name === "pg"
          ? pgOnly(sql`right(${sender}, length(${suffix}))`)
          : sql`substr(${sender}, -length(${suffix}))`;
      step?.("hubGroups");
      const groups = await tx
        .select({
          thread: messages.threadId,
          different: sql<number>`max(case when ${tail} = ${suffix} then 0 else 1 end)`.mapWith(Number),
        })
        .from(citations)
        .innerJoin(messages, eq(messages.id, citations.messageId))
        .innerJoin(mailboxes, box(accountId))
        .where(
          and(
            live(tx, accountId),
            eq(citations.accountId, threadAccount(tx, accountId)),
            eq(citations.citedId, pair.own),
            ne(messages.threadId, pair.source),
            ne(messages.threadId, pair.target),
          ),
        )
        .groupBy(messages.threadId)
        .limit(21 + moved.size);
      for (const row of groups) {
        if (!row.thread) continue;
        const thread = current(row.thread);
        if (thread === pair.source || thread === pair.target) continue;
        citing.add(thread);
        if (row.different || citing.size > 20) return true;
      }
      return false;
    }
    return { isHub, moved };
  }

  // The anchor can hold a whole conversation. Only the bare side may be
  // absorbed on the strength of matching deliveries. A competing chain or
  // another live member needs independent evidence.
  async function copyDirection(tx: Tx, accountId: string, pair: Pair, step?: ReportStep) {
    step?.("copyHeaders");
    const body = headerLookup(tx, accountId);
    const d = dialect(tx);
    const rows = await tx
      .select({
        id: messages.id,
        own: messages.messageIdHeader,
        thread: messages.threadId,
        from: messages.fromAddress,
        subject: messages.subject,
        reply: d.jsonGet(messageBodies.headers, "in-reply-to").as("reply"),
        refs: d.jsonGet(messageBodies.headers, "references").as("refs"),
      })
      .from(messages)
      .innerJoin(mailboxes, box(accountId))
      .leftJoin(body.source, body.on)
      .where(and(live(tx, accountId), eq(messages.messageIdHeader, pair.own!)))
      .limit(PAGE + 1);
    const parent = rows.find((r) => r.id === pair.id);
    if (rows.length > PAGE || !parent || !pair.target) return "thread.ambiguous";
    const richer = candidatesOf(parent.own, parent.reply, parent.refs).length > 0;
    const bare = richer ? pair.source : pair.target;
    const same = (r: typeof parent) => r.from === parent.from && r.subject === parent.subject;
    const copies = rows.filter((r) => r.thread === bare);
    if (
      !rows.some((r) => r.thread === pair.source && same(r)) ||
      !copies.length ||
      copies.some((r) => !same(r) || candidatesOf(r.own, r.reply, r.refs).length)
    )
      return "thread.ambiguous";
    step?.("copyMembers");
    const [other] = await tx
      .select({ id: messages.id })
      .from(messages)
      .innerJoin(mailboxes, box(accountId))
      .where(
        and(
          live(tx, accountId),
          eq(messages.threadId, bare),
          or(isNull(messages.messageIdHeader), ne(messages.messageIdHeader, pair.own!)),
        ),
      )
      .limit(1);
    if (other) return "thread.ambiguous";
    return richer ? null : "prefer-anchor";
  }

  async function verdict(
    tx: Tx,
    accountId: string,
    pair: Pair,
    continuation: boolean,
    isHub: (pair: Pair) => Promise<boolean>,
    step?: ReportStep,
  ) {
    if (!pair.trusted || !pair.own) return "thread.ambiguous";
    step?.("copies");
    const copies = await tx
      .select({
        thread: messages.threadId,
        trusted: notFailedAuthSql(messages),
        anchor: threads.rootMessageIdHeader,
      })
      .from(messages)
      .innerJoin(mailboxes, box(accountId))
      .leftJoin(
        threads,
        and(eq(threads.accountId, threadAccount(tx, accountId)), eq(threads.id, messages.threadId)),
      )
      .where(and(live(tx, accountId), eq(messages.messageIdHeader, pair.own)));
    if (!copies.length || copies.some((c) => !c.trusted)) return "thread.ambiguous";
    const different = copies.some((c) => c.thread !== pair.target);
    if (await isHub(pair)) return "thread.hub";
    if (different) {
      // A reply already indexed on the anchor may also be the witness for
      // this pair. Resolve the two deliveries before considering that reply.
      if (!pair.child || copies.some((c) => c.thread === pair.source && c.anchor === pair.own))
        return copyDirection(tx, accountId, pair, step);
      if (!copies.some((c) => c.thread === pair.target && c.anchor === pair.own)) return "thread.ambiguous";
    }

    const body = headerLookup(tx, accountId);
    const d = dialect(tx);
    const reply = d.jsonGet(messageBodies.headers, "in-reply-to");
    const refs = d.jsonGet(messageBodies.headers, "references");
    let read = 0;
    let after: string | undefined;
    do {
      step?.("verdictPage");
      const rows = await tx
        .select({
          id: messages.id,
          own: messages.messageIdHeader,
          to: messages.toAddresses,
          cc: messages.ccAddresses,
          locator: messages.nativeLocator,
          sent: mailboxes.sentFolder,
          trusted: notFailedAuthSql(messages),
          reply: reply.as("reply"),
          refs: refs.as("refs"),
        })
        .from(messages)
        .innerJoin(mailboxes, box(accountId))
        .innerJoin(body.source, body.on)
        .where(
          and(
            live(tx, accountId),
            eq(messages.threadId, pair.source),
            pair.child ? eq(messages.id, pair.child) : undefined,
            after ? lt(messages.id, after) : undefined,
          ),
        )
        .orderBy(desc(messages.id))
        .limit(PAGE);
      for (const child of rows) {
        const candidates = candidatesOf(child.own, child.reply, child.refs);
        const rank = candidates.indexOf(pair.own);
        if (rank < 0 || !child.trusted) continue;
        // Rerun the forward choice. A nearer hit in the source establishes its own branch,
        // even when an earlier candidate also names the proposed survivor.
        if (rank > 0) {
          const higher = candidates.slice(0, rank);
          let first: string | undefined;
          let conflict = false;
          for (let i = 0; i < higher.length; i += PAGE) {
            const chunk = higher.slice(i, i + PAGE);
            step?.("higherParents");
            const hits = await tx
              .select({ own: messages.messageIdHeader, thread: messages.threadId })
              .from(messages)
              .innerJoin(mailboxes, box(accountId))
              .where(and(live(tx, accountId), inArray(messages.messageIdHeader, chunk)));
            first ??= chunk.find((id) => hits.some((hit) => hit.own === id));
            if (
              hits.some(
                (hit) => hit.thread === pair.source || (hit.own === first && hit.thread !== pair.target),
              )
            ) {
              conflict = true;
              break;
            }
          }
          if (conflict) continue;
          const folder = (child.locator as { folder?: string })?.folder;
          if (first && folder && !sentCounterparty(folder, child.sent, child.to, child.cc, pair.from))
            continue;
        }
        return null;
      }
      read += rows.length;
      if (!continuation && read >= INLINE_ROWS) return "defer";
      after = rows.length === PAGE ? rows.at(-1)!.id : undefined;
    } while (after);
    return "thread.ambiguous";
  }

  /** The subject pass has independent evidence. Only a hub vetoes that match. */
  async function safeAnchorGroup(tx: Tx, accountId: string, group: string[]) {
    const lock = assertThreadStructure(tx, accountId);
    const seen = new Set<string>();
    const seeds = await pairs(tx, accountId, { threads: group });
    const { isHub } = hubCheck(tx, accountId, seeds);
    for (const pair of seeds) {
      if (!seen.has(pair.source) && pair.target && (await isHub(pair))) {
        await lock.audit({
          action: "thread.hub",
          payload: { threadId: pair.target, sourceThreadId: pair.source },
        });
        return false;
      }
      seen.add(pair.source);
    }
    return true;
  }

  async function restoredParents(tx: Tx, accountId: string, id: string) {
    const [child] = await tx
      .select({ thread: messages.threadId })
      .from(messages)
      .where(and(eq(messages.accountId, accountId), eq(messages.id, id)));
    if (!child?.thread) return [];
    return tx
      .select({ id: messages.id })
      .from(threads)
      .innerJoin(
        messages,
        and(eq(messages.accountId, accountId), eq(messages.messageIdHeader, threads.rootMessageIdHeader)),
      )
      .where(
        and(
          eq(threads.accountId, threadAccount(tx, accountId)),
          eq(threads.id, child.thread),
          isNull(messages.deletedAt),
        ),
      )
      .limit(1);
  }

  /** A unique parent and a trusted first-choice child prove the normal verdict
   * without a lookup per pair. Any uncertainty goes through the full resolver. */
  async function directLinks(tx: Tx, accountId: string, seeds: Pair[], hub: ReturnType<typeof hubCheck>, step?: ReportStep) {
    if (seeds.some((p) => !p.own || !p.trusted || !p.target)) return null;
    const parents = seeds.map((p) => p.own!);
    const sources = seeds.map((p) => p.source);
    if (new Set(sources).size !== seeds.length || new Set(parents).size !== seeds.length) return null;
    step?.("directCopies");
    const copies = await tx
      .select({ id: messages.id })
      .from(messages)
      .innerJoin(mailboxes, box(accountId))
      .where(and(live(tx, accountId), inArray(messages.messageIdHeader, parents)))
      .limit(seeds.length + 1);
    if (copies.length !== seeds.length) return null;
    const body = headerLookup(tx, accountId);
    const d = dialect(tx);
    step?.("directChildren");
    const children = await tx
      .select({
        thread: messages.threadId,
        own: messages.messageIdHeader,
        reply: d.jsonGet(messageBodies.headers, "in-reply-to").as("reply"),
        refs: d.jsonGet(messageBodies.headers, "references").as("refs"),
      })
      .from(messages)
      .innerJoin(mailboxes, box(accountId))
      .innerJoin(body.source, body.on)
      .where(and(live(tx, accountId), inArray(messages.threadId, sources), notFailedAuthSql(messages)))
      .limit(INLINE_ROWS + 1);
    if (children.length > INLINE_ROWS) return null;
    const proofs = children.map((c) => ({
      source: c.thread,
      parent: candidatesOf(c.own, c.reply, c.refs)[0],
    }));
    const links = [];
    for (const seed of seeds) {
      if (!proofs.some((c) => c.source === seed.source && c.parent === seed.own)) return null;
      let target = seed.target!;
      while (hub.moved.has(target)) target = hub.moved.get(target)!;
      if (target === seed.source || (await hub.isHub({ ...seed, target }))) return null;
      links.push({ source: seed.source, target });
      hub.moved.set(seed.source, target);
    }
    return links;
  }

  async function probeThreadAnchors(
    tx: Tx,
    accountId: string,
    ids: string[],
    opts: {
      restored?: boolean;
      continuation?: boolean;
      index?: boolean;
      after?: string;
      deadline?: number;
      step?: ReportStep | undefined;
    } = {},
  ): Promise<ThreadMove[]> {
    const lock = assertThreadStructure(tx, accountId);
    const changes: ThreadMove[] = [];
    if (!ids.length) return changes;
    if (opts.index || opts.restored) {
      opts.step?.("citations");
      const indexed = !opts.restored && ids.length === 1 && lock.indexedMessage === ids[0]
        ? { parents: [] }
        : await indexLetters(tx, accountId, ids, candidatesOf, { replace: opts.restored });
      if (!opts.restored) {
        // The single-letter lock already checked both reverse indexes. No other
        // writer can add a witness while it is held, and self citations are excluded.
        if (!lock.rules && ids.length === 1) return changes;
      }
      ids = [...new Set([...ids, ...indexed.parents])];
    }
    if (opts.restored) ids = [...ids, ...(await restoredParents(tx, accountId, ids[0]!)).map((r) => r.id)];
    let remaining = inlineRemaining.get(tx) ?? INLINE_ROWS;
    const checked = new Set<string>();
    opts.step?.("reverse");
    const indexed = await reversePairs(tx, accountId, ids, opts.after);
    opts.step?.("headers");
    const legacy = opts.after ? [] : await pairs(tx, accountId, { messages: ids });
    const seeds: Pair[] = [
      ...indexed,
      ...legacy.filter((p) => !indexed.some((r) => r.id === p.id && r.source === p.source)),
    ];
    const hub = hubCheck(tx, accountId, seeds, opts.step);
    if (seeds.length > 1 && seeds.length <= PAGE && !opts.continuation && dialect(tx).name === "pg") {
      const links = await directLinks(tx, accountId, seeds, hub, opts.step);
      if (links) {
        opts.step?.("merge");
        const batch = await mergeDirectReplies(tx, accountId, links, remaining, participantLimit, opts.step);
        if (batch) {
          inlineRemaining.set(tx, remaining - batch.rows);
          return batch.changes;
        }
      }
      hub.moved.clear();
    }
    const { isHub, moved: redirects } = hub;
    for (const [i, seed] of seeds.entries()) {
      // The bulk merge declined. Let one verdict finish, then resume the
      // other parents under fresh locks instead of holding up incoming mail.
      if (i && opts.deadline !== undefined && performance.now() >= opts.deadline) {
        opts.step?.("cursor");
        await enqueue(tx, accountId, ...seeds.slice(i).map((p) => p.id));
        break;
      }
      const pair = { ...seed };
      while (redirects.has(pair.source)) pair.source = redirects.get(pair.source)!;
      while (pair.target && redirects.has(pair.target)) pair.target = redirects.get(pair.target)!;
      if (!pair.target || pair.source === pair.target) continue;
      const proof = JSON.stringify([pair.source, pair.target, pair.own, pair.child]);
      if (checked.has(proof)) continue;
      checked.add(proof);
      const refused = await verdict(tx, accountId, pair, !!opts.continuation, isHub, opts.step);
      if (refused === "prefer-anchor") {
        [pair.source, pair.target] = [pair.target, pair.source];
      } else if (refused) {
        if (refused === "defer") {
          opts.step?.("cursor");
          await enqueue(tx, accountId, pair.id);
        } else {
          opts.step?.("refusal");
          await assertThreadStructure(tx, accountId).audit({
            action: refused,
            payload: { threadId: pair.target, sourceThreadId: pair.source },
          });
        }
        continue;
      }
      opts.step?.("merge");
      const moved = await mergeLockedThreads(tx, accountId, pair.target, [pair.source], {
        automatic: true,
        step: opts.step,
        now: new Date(),
        participantLimit,
        remaining: opts.continuation ? undefined : remaining,
      });
      if (!moved) {
        opts.step?.("cursor");
        await enqueue(tx, accountId, pair.id);
      } else {
        redirects.set(pair.source, pair.target);
        remaining -= moved.rows;
        inlineRemaining.set(tx, remaining);
        changes.push(...moved.changes);
      }
    }
    return changes;
  }

  type Progress = { scanned: number; examined: number; changed: number };

  async function repairThreadAnchors(
    db: Tx,
    accountId: string,
    takeSlot?: (tx: Tx) => Promise<boolean>,
    onProgress?: (counts: Progress, outcome: "page" | "cleanup" | "busy") => void,
    step?: ReportStep,
    mode: "drain" | "slice" | "cleanup" = "drain",
  ) {
    // Both the worker and standalone drain enter here before acquiring a slot.
    const paused: string | undefined =
      typeof process === "undefined" ? undefined : process.env?.OHMAIL_PAUSE_THREAD_REPAIR;
    if (paused?.split(",").some((entry) => entry.trim() === "*" || entry.trim() === accountId)) return false;
    step?.("cursor");
    if (dialect(db).name === "pg" && (await threadRepairSettled(db, accountId))) return false;
    const counts = { scanned: 0, examined: 0, changed: 0 };
    // Each visit starts with a page. Only a continuation prefers cleanup,
    // so a repeatedly cancelled deletion cannot starve either walk.
    if (mode !== "drain") {
      if (
        (await hasThreadCleanup(db, accountId)) &&
        (mode === "cleanup" ||
          ((await readPassProgress(db, accountPass("thread_anchors", accountId))).doneAt &&
            !(await citationWork(db, accountId))))
      ) {
        step?.("cleanup");
        const pending = await cleanupThreadSources(db, accountId, takeSlot);
        onProgress?.(counts, pending === undefined ? "busy" : "cleanup");
        if (pending === undefined) return;
        step?.("cursor");
        return pending || !(await threadRepairSettled(db, accountId));
      }
      const more = await repairPage(db, accountId, counts, takeSlot, step, true);
      if (more === null) return false;
      onProgress?.(counts, more === undefined ? "busy" : "page");
      if (more === undefined) return;
      step?.("cursor");
      return more || (await hasThreadCleanup(db, accountId));
    }
    const result = await repairPage(db, accountId, counts, takeSlot, step);
    const more = result === null ? false : result;
    step?.("cleanup");
    const pending = await cleanupThreadSources(db, accountId, takeSlot);
    if (more !== undefined || pending) onProgress?.(counts, result == null ? "cleanup" : "page");
    return pending === undefined ? undefined : pending || more;
  }

  async function repairPage(
    db: Tx, accountId: string, counts: Progress, takeSlot?: (tx: Tx) => Promise<boolean>,
    step?: ReportStep, single = false,
  ) {
    const pass = accountPass("thread_anchors", accountId);
    if (!(await readPassProgress(db, pass)).doneAt) {
      const moreAnchors = await db.transaction(async (raw) => {
        const tx = raw as Tx;
        step?.("lock");
        await limitRepairStatements(tx);
        if (takeSlot && !(await takeSlot(tx))) return;
        if (await lockThreadStructure(tx, accountId, undefined, "yield") === "busy") return;
        step?.("cursor");
        const deadline = performance.now() + 200;
        const marks = await readPassProgress(tx, pass);
        if (marks.doneAt) return false;
        const cursor = decode(marks.cursor);
        step?.("roots");
        const pending = cursor.pending?.shift();
        const ids: string[] = [];
        if (pending) ids.push(pending);
        else if (dialect(tx).name === "pg") counts.scanned = await anchorPage(tx, accountId, cursor, ids);
        else {
          const rows = await tx
            .select({ id: messages.id, source: sql<string>`${threads.id}`.as("anchor_thread") })
            .from(threads)
            .innerJoin(
              messages,
              and(
                eq(messages.accountId, threads.accountId),
                eq(messages.messageIdHeader, threads.rootMessageIdHeader),
                ne(messages.threadId, threads.id),
              ),
            )
            .innerJoin(mailboxes, box(accountId))
            .where(
              and(
                eq(threads.accountId, threadAccount(tx, accountId)),
                live(tx, accountId),
                cursor.after ? gt(threads.id, cursor.after) : undefined,
              ),
            )
            .orderBy(asc(threads.id))
            .limit(PAGE);
          counts.scanned = rows.length;
          ids.push(...rows.map((r) => r.id));
          if (rows.length < PAGE) cursor.scanned = true;
          else cursor.after = rows.at(-1)!.source;
        }
        step?.("cursor");
        const done = !!cursor.scanned && !cursor.pending?.length;
        const now = new Date();
        await writePassProgress(tx, pass, {
          startedAt: marks.startedAt ?? now,
          cursor: done ? null : JSON.stringify(cursor),
          doneAt: done ? now : null,
        });
        const changes = await probeThreadAnchors(tx, accountId, ids, {
          step,
          continuation: !!pending,
          deadline: pending ? undefined : deadline,
        });
        counts.examined += ids.length;
        counts.changed += changes.length;
        // A merge can rearm the pass. Finish its bounded pages before the
        // citation walk can reach the same split in a different key order.
        step?.("cursor");
        const more = !done || !(await readPassProgress(tx, pass)).doneAt;
        step?.("changes");
        await recordChanges(
          tx as LedgerTx,
          changes.map((c) => ({ ...c, accountId, meta: null })),
        );
        step?.("commit");
        return more;
      });
      if (moreAnchors !== false) return moreAnchors;
      if (single) {
        step?.("cursor");
        return !!(await citationWork(db, accountId));
      }
    }
    step?.("cursor");
    // A postponed citation walk is idle. Only a lost lock or slot is busy.
    if (!(await citationWork(db, accountId))) return null;
    let attempt: CitationAttempt | undefined;
    try {
      return await db.transaction(async (raw) => {
        const tx = raw as Tx;
        step?.("lock");
        await limitRepairStatements(tx);
        if (takeSlot && !(await takeSlot(tx))) return;
        if (await lockThreadStructure(tx, accountId, undefined, "yield") === "busy") return;
        const deadline = performance.now() + 200;
        step?.("citations");
        const page = await citationPage(tx, accountId, candidatesOf, deadline, (page) => {
          attempt = page;
        });
        if (!page) return attempt ? false : single ? null : undefined;
        counts.examined += attempt?.ids.length ?? 0;
        const changes = [];
        // Stop between independent units. Always let one placement or one
        // reverse-only batch advance, even on a consistently slow store.
        const missing = page.rows.filter((row) => !row.thread);
        for (const [i, row] of missing.entries()) {
          if (i && performance.now() >= deadline) {
            await queueCitations(
              tx,
              accountId,
              missing.slice(i).map(({ id }) => ({ id, offset: 0 })),
            );
            break;
          }
          changes.push(...(await resolveMissing(tx, accountId, row, step)));
        }
        for (let i = 0; i < page.ids.length; i += PAGE) {
          if ((i || page.rows.length) && performance.now() >= deadline) {
            await queueCitations(
              tx,
              accountId,
              page.ids.slice(i).map((id) => ({ id, child: "" })),
            );
            break;
          }
          changes.push(
            ...(await probeThreadAnchors(tx, accountId, page.ids.slice(i, i + PAGE), { after: page.after, step })),
          );
        }
        step?.("cursor");
        const more = !!(await citationWork(tx, accountId));
        counts.changed += changes.length;
        step?.("changes");
        if (changes.length)
          await recordChanges(
            tx as LedgerTx,
            changes.map((c) => ({ ...c, accountId, meta: null })),
          );
        step?.("commit");
        return more;
      });
    } catch (error) {
      const failed = attempt;
      if (failed && citationDataFailure(error))
        await db.transaction(async (raw) => {
          const tx = raw as Tx;
          await limitRepairStatements(tx);
          try {
            await lockThreadStructure(tx, accountId);
          } catch (lockError) {
            step?.("lock");
            throw lockError;
          }
          await postponeCitations(tx, accountId, failed);
        });
      throw error;
    }
  }

  return { probeThreadAnchors, repairThreadAnchors, safeAnchorGroup };
}

export async function cleanupThreadSources(
  db: Tx,
  accountId: string,
  takeSlot?: (tx: Tx) => Promise<boolean>,
) {
  if (dialect(db).name !== "pg" || !(await hasThreadCleanup(db, accountId))) return false;
  // Also drain after a restart with both walks complete. A cleanup failure
  // must never rewind a committed page or count against its retry limit.
  return db.transaction(async (raw) => {
    const tx = raw as Tx;
    await limitRepairStatements(tx);
    if (takeSlot && !(await takeSlot(tx))) return;
    return cleanupRetiredThreads(tx, accountId);
  });
}
