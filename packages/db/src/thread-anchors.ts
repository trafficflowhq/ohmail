import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { accountPass, readPassProgress, writePassProgress } from "./pass-progress.js";
import {
  assertThreadStructure,
  lockThreadStructure,
  mergeLockedThreads,
  mergeDirectReplies,
  type ThreadMove,
} from "./thread-merge.js";
import { mailboxes, messageBodies, messages, threads } from "./schema-mail.js";
import { notFailedAuthSql } from "./own-mail.js";
import { recordChanges, type LedgerTx, type Tx } from "./change-log.js";
import { dialect, pgOnly } from "./dialect/index.js";

const INLINE_ROWS = 500;
// Backfill can call the resolver once per message inside one transaction.
const inlineRemaining = new WeakMap<Tx, number>();
const PAGE = 100;
const live = (accountId: string) =>
  and(eq(messages.accountId, accountId), isNull(messages.deletedAt), isNull(mailboxes.erasedAt));
const box = (accountId: string) =>
  and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, accountId));
const body = (accountId: string) =>
  and(eq(messageBodies.messageId, messages.id), eq(messageBodies.accountId, accountId));

interface Cursor {
  after?: string;
  pending?: string[];
  scanned?: boolean;
}
function decode(cursor: string | null): Cursor {
  return cursor === null ? {} : (JSON.parse(cursor) as Cursor);
}

async function enqueue(tx: Tx, accountId: string, id: string) {
  const pass = accountPass("thread_anchors", accountId);
  const marks = await readPassProgress(tx, pass);
  const cursor = decode(marks.cursor);
  if (marks.doneAt) cursor.scanned = true;
  cursor.pending = [...new Set([...(cursor.pending ?? []), id])];
  // A burst beyond the queue budget re-arms the indexed walk, which covers every pending pair.
  if (cursor.pending.length > PAGE) {
    cursor.pending = cursor.pending.slice(0, PAGE);
    delete cursor.after;
    delete cursor.scanned;
  }
  await writePassProgress(tx, pass, {
    cursor: JSON.stringify(cursor),
    doneAt: null,
    requestedAt: new Date(),
  });
}

async function pairs(tx: Tx, accountId: string, scope: { messages: string[] } | { threads: string[] }) {
  return tx
    .select({
      id: messages.id,
      own: messages.messageIdHeader,
      target: messages.threadId,
      source: sql<string>`${threads.id}`.as("anchor_thread"),
      from: messages.fromAddress,
      trusted: notFailedAuthSql(messages),
    })
    .from(messages)
    .innerJoin(mailboxes, box(accountId))
    .innerJoin(
      threads,
      and(eq(threads.accountId, accountId), eq(threads.rootMessageIdHeader, messages.messageIdHeader)),
    )
    .where(
      and(
        live(accountId),
        ne(messages.threadId, threads.id),
        "messages" in scope
          ? inArray(messages.id, scope.messages)
          : and(inArray(threads.id, scope.threads), inArray(messages.threadId, scope.threads)),
      ),
    );
}

type Pair = Awaited<ReturnType<typeof pairs>>[number];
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
}: {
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
  /** Limit the account in message order before touching bodies. Look up each body
   * by message id so the planner cannot scan a tenant's headers for a rare hit. */
  async function readSample(tx: Tx, accountId: string, only: string | null) {
    const d = dialect(tx);
    const reply = d.jsonGet(sql`b.headers`, "in-reply-to");
    const refs = d.jsonGet(sql`b.headers`, "references");
    const needle = JSON.stringify(only).slice(1, -1);
    const contains = (field: typeof reply) =>
      d.name === "pg" ? pgOnly(sql`strpos(${field}::text, ${needle}) > 0`) : sql`instr(${field}, ${needle}) > 0`;
    const lookup =
      d.name === "pg"
        ? pgOnly(sql`cross join lateral (select headers from message_bodies
          where message_id = recent.id and account_id = ${accountId} limit 1) b`)
        : sql`cross join message_bodies b on b.message_id = recent.id and b.account_id = ${accountId}`;
    const rows = await d.exec(
      tx,
      sql`
      select recent.thread_id, recent.from_address, recent.message_id_header, ${reply} as reply, ${refs} as refs
      from (
        select id, mailbox_id, thread_id, from_address, message_id_header
        from messages where account_id = ${accountId} and deleted_at is null
        order by date desc nulls last, id desc limit 2000
      ) recent
      join mailboxes mb on mb.id = recent.mailbox_id and mb.account_id = ${accountId} and mb.erased_at is null
      ${lookup}
      where recent.thread_id is not null
        ${only ? sql`and (${contains(reply)} or ${contains(refs)})` : sql``}`,
    );
    const citations = new Map<string, { thread: string; from: string }[]>();
    for (const [thread, from, own, replyIds, references] of rows) {
      const citation = { thread: String(thread), from: String(from) };
      for (const id of candidatesOf(own as string | null, replyIds, references)) {
        const list = citations.get(id) ?? [];
        list.push(citation);
        citations.set(id, list);
      }
    }
    return citations;
  }

  function hubCheck(tx: Tx, accountId: string, seeds: Pair[]) {
    let sample: ReturnType<typeof readSample> | undefined;
    const moved = new Map<string, string>();
    async function isHub(pair: Pair) {
      if (!pair.own || !pair.target) return false;
      sample ??= readSample(tx, accountId, seeds.length === 1 ? pair.own : null);
      const citing = new Set<string>();
      const parentDomain = domain(pair.from);
      for (const row of (await sample).get(pair.own) ?? []) {
        // Follow earlier merges so exclusions and distinct counts reflect the current pair.
        let thread = row.thread;
        while (moved.has(thread)) thread = moved.get(thread)!;
        if (thread === pair.source || thread === pair.target) continue;
        citing.add(thread);
        if (citing.size > 20 || domain(row.from) !== parentDomain) return true;
      }
      return false;
    }
    return { isHub, moved };
  }

  async function verdict(
    tx: Tx,
    accountId: string,
    pair: Pair,
    continuation: boolean,
    isHub: (pair: Pair) => Promise<boolean>,
  ) {
    if (!pair.trusted || !pair.own) return "thread.ambiguous";
    const copies = await tx
      .select({ thread: messages.threadId, trusted: notFailedAuthSql(messages) })
      .from(messages)
      .innerJoin(mailboxes, box(accountId))
      .where(and(live(accountId), eq(messages.messageIdHeader, pair.own)));
    if (!copies.length || copies.some((c) => !c.trusted || c.thread !== pair.target))
      return "thread.ambiguous";
    if (await isHub(pair)) return "thread.hub";

    const d = dialect(tx);
    const reply = d.jsonGet(messageBodies.headers, "in-reply-to");
    const refs = d.jsonGet(messageBodies.headers, "references");
    let read = 0;
    let after: string | undefined;
    do {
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
        .innerJoin(messageBodies, body(accountId))
        .where(
          and(
            live(accountId),
            eq(messages.threadId, pair.source),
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
          const hits = await tx
            .select({ own: messages.messageIdHeader, thread: messages.threadId })
            .from(messages)
            .innerJoin(mailboxes, box(accountId))
            .where(and(live(accountId), inArray(messages.messageIdHeader, higher)));
          const first = higher.find((id) => hits.some((hit) => hit.own === id));
          if (
            hits.some(
              (hit) => hit.thread === pair.source || (hit.own === first && hit.thread !== pair.target),
            )
          )
            continue;
          const folder = (child.locator as { folder?: string })?.folder;
          if (hits.length && folder && !sentCounterparty(folder, child.sent, child.to, child.cc, pair.from))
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
      .where(and(eq(threads.accountId, accountId), eq(threads.id, child.thread), isNull(messages.deletedAt)))
      .limit(1);
  }

  /** A unique parent and a trusted first-choice child prove the normal verdict
   * without a lookup per pair. Any uncertainty goes through the full resolver. */
  async function directLinks(tx: Tx, accountId: string, seeds: Pair[], hub: ReturnType<typeof hubCheck>) {
    if (seeds.some((p) => !p.own || !p.trusted || !p.target)) return null;
    const parents = seeds.map((p) => p.own!);
    const sources = seeds.map((p) => p.source);
    if (new Set(sources).size !== seeds.length || new Set(parents).size !== seeds.length) return null;
    const copies = await tx
      .select({ id: messages.id })
      .from(messages)
      .innerJoin(mailboxes, box(accountId))
      .where(and(live(accountId), inArray(messages.messageIdHeader, parents)))
      .limit(seeds.length + 1);
    if (copies.length !== seeds.length) return null;
    const d = dialect(tx);
    const children = await tx
      .select({
        thread: messages.threadId,
        own: messages.messageIdHeader,
        reply: d.jsonGet(messageBodies.headers, "in-reply-to").as("reply"),
        refs: d.jsonGet(messageBodies.headers, "references").as("refs"),
      })
      .from(messages)
      .innerJoin(mailboxes, box(accountId))
      .innerJoin(messageBodies, body(accountId))
      .where(and(live(accountId), inArray(messages.threadId, sources), notFailedAuthSql(messages)))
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
    opts: { restored?: boolean; continuation?: boolean } = {},
  ): Promise<ThreadMove[]> {
    assertThreadStructure(tx, accountId);
    const changes: ThreadMove[] = [];
    if (opts.restored) ids = [...ids, ...(await restoredParents(tx, accountId, ids[0]!)).map((r) => r.id)];
    let remaining = inlineRemaining.get(tx) ?? INLINE_ROWS;
    const checked = new Set<string>();
    const seeds = await pairs(tx, accountId, { messages: ids });
    const hub = hubCheck(tx, accountId, seeds);
    if (seeds.length > 1 && seeds.length <= PAGE && !opts.continuation && dialect(tx).name === "pg") {
      const links = await directLinks(tx, accountId, seeds, hub);
      if (links) {
        const batch = await mergeDirectReplies(tx, accountId, links, remaining, participantLimit);
        if (batch) {
          inlineRemaining.set(tx, remaining - batch.rows);
          return batch.changes;
        }
      }
      hub.moved.clear();
    }
    const { isHub, moved: redirects } = hub;
    for (const seed of seeds) {
      if (checked.has(seed.source)) continue;
      checked.add(seed.source);
      // A previous move in this run can have changed either endpoint.
      const pair = changes.length ? (await pairs(tx, accountId, { messages: [seed.id] }))[0] : seed;
      if (!pair?.target) continue;
      const refused = await verdict(tx, accountId, pair, !!opts.continuation, isHub);
      if (refused) {
        if (refused === "defer") await enqueue(tx, accountId, pair.id);
        else
          await assertThreadStructure(tx, accountId).audit({
            action: refused,
            payload: { threadId: pair.target, sourceThreadId: pair.source },
          });
        continue;
      }
      const moved = await mergeLockedThreads(tx, accountId, pair.target, [pair.source], {
        automatic: true,
        now: new Date(),
        participantLimit,
        remaining: opts.continuation ? undefined : remaining,
      });
      if (!moved) await enqueue(tx, accountId, pair.id);
      else {
        redirects.set(pair.source, pair.target);
        remaining -= moved.rows;
        inlineRemaining.set(tx, remaining);
        changes.push(...moved.changes);
      }
    }
    return changes;
  }

  /** One roster turn visits only split anchors. All copies of an anchor share its verdict. */
  async function repairThreadAnchors(db: Tx, accountId: string, takeSlot?: (tx: Tx) => Promise<boolean>) {
    const pass = accountPass("thread_anchors", accountId);
    if ((await readPassProgress(db, pass)).doneAt) return;
    await db.transaction(async (raw) => {
      const tx = raw as Tx;
      if (takeSlot && !(await takeSlot(tx))) return;
      await lockThreadStructure(tx, accountId);
      const marks = await readPassProgress(tx, pass);
      if (marks.doneAt) return;
      const cursor = decode(marks.cursor);
      const pending = cursor.pending?.shift();
      const ids: string[] = [];
      if (pending) ids.push(pending);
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
              eq(threads.accountId, accountId),
              live(accountId),
              cursor.after ? gt(threads.id, cursor.after) : undefined,
            ),
          )
          .orderBy(asc(threads.id))
          .limit(PAGE);
        ids.push(...rows.map((r) => r.id));
        if (rows.length < PAGE) cursor.scanned = true;
        else cursor.after = rows.at(-1)!.source;
      }
      const done = !!cursor.scanned && !cursor.pending?.length;
      const now = new Date();
      await writePassProgress(tx, pass, {
        startedAt: marks.startedAt ?? now,
        cursor: done ? null : JSON.stringify(cursor),
        doneAt: done ? now : null,
      });
      const changes = await probeThreadAnchors(tx, accountId, ids, { continuation: !!pending });
      await recordChanges(
        tx as LedgerTx,
        changes.map((c) => ({ ...c, accountId, meta: null })),
      );
    });
  }

  return { probeThreadAnchors, repairThreadAnchors, safeAnchorGroup };
}
