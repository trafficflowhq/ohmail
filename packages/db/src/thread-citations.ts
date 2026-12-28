import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Tx } from "./change-log.js";
import { assertThreadStructure, threadAccount } from "./thread-merge.js";
import { dialect, pgOnly } from "./dialect/index.js";
import { accountPass, type PassMarks, readPassProgress, writePassProgress } from "./pass-progress.js";
import {
  mailboxes,
  messageBodies,
  messages,
  threads,
  messageThreadCitations as citations,
} from "./schema-mail.js";

export const PAGE = 100;
const MAX_EDGES = 500;
const MAX_BYTES = 256 * 1024;
type Position = { date: string | null; id: string };
type Pending = { id: string; offset: number } | { id: string; child: string };
interface Cursor {
  after?: Position;
  pending?: Pending[];
  scanned?: boolean;
  failures?: number;
  retry?: number;
  skipped?: { count: number; last: string[] };
}
export type Candidates = (own: string | null, reply: unknown, refs: unknown) => string[];

export const live = (tx: Tx, accountId: string) =>
  and(
    eq(messages.accountId, threadAccount(tx, accountId)),
    isNull(messages.deletedAt),
    isNull(mailboxes.erasedAt),
  );
export const box = (accountId: string) =>
  and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, accountId));

const pass = (accountId: string) => accountPass("thread_citations", accountId);
const decode = (cursor: string | null): Cursor => (cursor ? JSON.parse(cursor) : {});

const uuid = (id: string) => typeof id === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id);

// Accept the walk's stored text. Only the database compares the fractional seconds.
function knownStamp(date: string, pg: boolean) {
  if (typeof date !== "string") return false;
  if (!pg) return /^-?\d+$/.test(date) && Number.isSafeInteger(Number(date));
  const stamp = /^[1-9]\d{3}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?[+-](?:0\d|1[0-5])(?::[0-5]\d)?$/;
  const day = date.slice(0, 10);
  return stamp.test(date) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
}

// Filter the fixed recent window only when the cursor proves which letters were indexed.
export function citationSampleFilter(tx: Tx, { cursor, startedAt }: PassMarks) {
  if (!cursor || !startedAt) return sql``;
  let state: Cursor;
  try {
    state = decode(cursor);
  } catch {
    return sql``;
  }
  if (
    !state?.after || state.skipped ||
    Object.keys(state).some(k => !["after", "pending", "scanned", "failures", "retry"].includes(k)) ||
    Object.keys(state.after).length !== 2 || !uuid(state.after.id) ||
    (state.scanned !== undefined && typeof state.scanned !== "boolean") ||
    (state.failures !== undefined && !Number.isSafeInteger(state.failures)) ||
    (state.retry !== undefined && !Number.isSafeInteger(state.retry))
  ) return sql``;

  const pending: string[] = [];
  if (state.pending !== undefined && !Array.isArray(state.pending)) return sql``;
  for (const item of state.pending ?? []) {
    if (!item || !uuid(item.id) || Object.keys(item).length !== 2) return sql``;
    if ("offset" in item && Number.isSafeInteger(item.offset) && item.offset >= 0) pending.push(item.id);
    else if (!("child" in item) || (item.child !== "" && !uuid(item.child))) return sql``;
  }

  const d = dialect(tx);
  const pg = d.name === "pg";
  const { date, id } = state.after;
  let behind = sql`recent.date is null and recent.id < ${id}`;
  if (date !== null) {
    if (!knownStamp(date, pg)) return sql``;
    const stamp = pg ? pgOnly(sql`${date}::timestamptz`) : sql`${Number(date)}`;
    behind = sql`recent.date is null or (recent.date, recent.id) < (${stamp}, ${id})`;
  }
  // A tombstone undone since the walk began may have been invisible at its seek.
  // Older writers can also insert or restore without maintaining the index. Their stamp is taken before
  // they commit, perhaps by another clock, so the hour before the walk began counts as well.
  const since = d.ts(new Date(startedAt.getTime() - 60 * 60_000));
  return sql`and (${behind} or recent.created_at >= ${since} or recent.updated_at >= ${since}
    ${pending.length ? sql`or ${inArray(sql`recent.id`, pending)}` : sql``})`;
}

export async function queueCitations(tx: Tx, accountId: string, pending: Pending[]) {
  if (!pending.length) return;
  const key = pass(accountId);
  const marks = await readPassProgress(tx, key);
  const cursor = decode(marks.cursor);
  if (marks.doneAt) cursor.scanned = true;
  const queue = (cursor.pending ??= []);
  // Keep the date seek independent of overflow. One letter may owe both a
  // forward suffix and a reverse continuation. Neither can displace the other.
  const keyOf = (item: Pending) => ("offset" in item ? "forward:" : "reverse:") + item.id;
  const byDirection = new Map(queue.map((item) => [keyOf(item), item]));
  for (const item of pending) byDirection.set(keyOf(item), item);
  cursor.pending = [...byDirection.values()];
  await writePassProgress(tx, key, { doneAt: null, requestedAt: new Date(), cursor: JSON.stringify(cursor) });
}

async function page(tx: Tx, accountId: string, after?: Position) {
  const pg = dialect(tx).name === "pg";
  // Preserve the server's full timestamp precision. Seek the null tail separately.
  const read = (undated: boolean, limit: number) =>
    tx
      .select({
        id: messages.id,
        date: sql<string | null>`cast(${messages.date} as text)`.as("stamp"),
      })
      .from(messages)
      .where(
        and(
          eq(messages.accountId, threadAccount(tx, accountId)),
          isNull(messages.deletedAt),
          sql`exists (select 1 from mailboxes b where b.id = ${messages.mailboxId}
            and b.account_id = ${accountId} and b.erased_at is null ${pg ? sql`offset 0` : sql``})`,
          undated ? isNull(messages.date) : sql`${messages.date} is not null`,
          !after
            ? undefined
            : undated
              ? after.date === null
                ? sql`${messages.id} < ${after.id}`
                : undefined
              : sql`(${messages.date},${messages.id}) < (${pg ? pgOnly(sql`${after.date}::timestamptz`) : sql`${Number(after.date)}`},${after.id})`,
        ),
      )
      .orderBy(sql`${messages.date} desc nulls last, ${messages.id} desc`)
      .limit(limit);
  const rows = after?.date === null ? [] : await read(false, PAGE);
  if (rows.length < PAGE) rows.push(...(await read(true, PAGE - rows.length)));
  return rows;
}

// Fetch a batch by primary key before joining its live mailbox and tenant.
// The limit keeps the planner from starting at an underestimated mailbox.
export function messageBatch(tx: Tx, accountId: string, ids: string[]) {
  if (dialect(tx).name === "pg" && ids.length > 1) {
    return {
      source: tx
        .select({
          id: messages.id,
          accountId: messages.accountId,
          mailboxId: messages.mailboxId,
          messageIdHeader: messages.messageIdHeader,
          threadId: messages.threadId,
          subject: messages.subject,
          fromAddress: messages.fromAddress,
          date: messages.date,
          authVerdict: messages.authVerdict,
          deletedAt: messages.deletedAt,
        })
        .from(messages)
        .where(and(inArray(messages.id, ids), eq(messages.accountId, threadAccount(tx, accountId))))
        .limit(ids.length)
        .as("messages"),
      filter: undefined,
    };
  }
  return { source: messages, filter: inArray(messages.id, ids) };
}

// Correlate on the message before joining headers. A plain join can put
// message_id in a join filter and rescan the account for each outer row.
export function headerLookup(tx: Tx, accountId: string) {
  if (dialect(tx).name === "pg") {
    return {
      source: sql`lateral (select headers from message_bodies
        where message_id = ${messages.id} and account_id = ${threadAccount(tx, accountId)} limit 1) as message_bodies`,
      on: sql`true`,
    };
  }
  return {
    source: messageBodies,
    on: and(eq(messageBodies.accountId, accountId), eq(messageBodies.messageId, messages.id)),
  };
}

async function letters(tx: Tx, accountId: string, ids: string[]) {
  const d = dialect(tx);
  const batch = messageBatch(tx, accountId, ids);
  const body = headerLookup(tx, accountId);
  return tx
    .select({
      id: messages.id,
      own: messages.messageIdHeader,
      thread: messages.threadId,
      subject: messages.subject,
      from: messages.fromAddress,
      date: messages.date,
      reply: d.jsonGet(messageBodies.headers, "in-reply-to").as("reply"),
      refs: d.jsonGet(messageBodies.headers, "references").as("refs"),
    })
    .from(batch.source)
    .innerJoin(mailboxes, box(accountId))
    .leftJoin(body.source, body.on)
    .where(and(live(tx, accountId), batch.filter));
}
export type CitationLetter = Awaited<ReturnType<typeof letters>>[number];

// Keep both probe columns on the input side of the lateral join. Without
// the subquery boundary a new account can be estimated at one row, which
// makes scanning its mailbox look cheaper than using the header index.
async function parentHits(tx: Tx, accountId: string, targets: string[]) {
  if (dialect(tx).name === "pg") {
    return tx.select({
      own: sql<string>`probe.header`,
      id: sql<string>`hit.id`,
      thread: sql<string>`hit.thread_id`,
      anchor: sql<string | null>`hit.root_message_id_header`,
    }).from(pgOnly(sql`(
        select ${accountId}::uuid as account_id, target.header
        from jsonb_array_elements_text(${JSON.stringify(targets)}::jsonb) as target(header)
        offset 0
      ) probe
      cross join lateral (
        select m.id, m.thread_id, t.root_message_id_header
        from messages m
        join mailboxes b on b.account_id = probe.account_id and b.id = m.mailbox_id
        left join threads t on t.account_id = probe.account_id and t.id = m.thread_id
        where m.account_id = probe.account_id and m.message_id_header = probe.header
          and m.deleted_at is null and b.erased_at is null and m.thread_id is not null
        order by (t.root_message_id_header = probe.header) desc nulls last
        limit 1
      ) hit`));
  }
  return tx
    .select({
      id: messages.id,
      own: messages.messageIdHeader,
      thread: messages.threadId,
      anchor: threads.rootMessageIdHeader,
    })
    .from(messages)
    .innerJoin(mailboxes, box(accountId))
    .leftJoin(threads, and(eq(threads.id, messages.threadId), eq(threads.accountId, accountId)))
    .where(and(live(tx, accountId), inArray(messages.messageIdHeader, targets)));
}

/** Only verified replacement headers can remove old citations. Replaying an unchanged
 * page uses the same priority keys and does not rewrite an existing edge. */
export async function indexLetters(
  tx: Tx,
  accountId: string,
  ids: string[],
  candidatesOf: Candidates,
  options: { replace?: boolean; offsets?: Map<string, number>; deadline?: number } = {},
) {
  const lock = assertThreadStructure(tx, accountId);
  const rows = await letters(tx, accountId, ids);
  const edges: Omit<typeof citations.$inferInsert, "accountId">[] = [];
  const pending: Pending[] = [];
  const encoder = new TextEncoder();
  let bytes = 0;
  for (const row of rows) {
    const offset = options.offsets?.get(row.id) ?? 0;
    if (edges.length && options.deadline !== undefined && performance.now() >= options.deadline) {
      pending.push({ id: row.id, offset });
      continue;
    }
    const chain = candidatesOf(row.own, row.reply, row.refs);
    for (let priority = offset; priority < chain.length; priority++) {
      const citedId = chain[priority]!;
      bytes += encoder.encode(citedId).length;
      if (edges.length >= MAX_EDGES || bytes > MAX_BYTES) {
        pending.push({ id: row.id, offset: priority });
        break;
      }
      edges.push({ messageId: row.id, citedId, priority });
    }
  }
  if (options.replace) {
    await tx
      .delete(citations)
      .where(and(eq(citations.accountId, accountId), inArray(citations.messageId, ids)));
  }
  const batch = dialect(tx).name === "pg" ? MAX_EDGES : PAGE;
  for (let i = 0; i < edges.length; i += batch) {
    await lock.insertCitations(edges.slice(i, i + batch));
  }
  await queueCitations(tx, accountId, pending);
  const parents = new Set<string>();
  if (options.deadline !== undefined || options.replace) {
    // The parent need not have been indexed yet. Only the nearest live hit can carry a letter.
    const targets = [...new Set(edges.map((e) => e.citedId))];
    // One representative per cited id bounds reverse work even when a
    // notification system has reused a header in many different threads.
    const hits = new Map<string, { id: string; thread: string | null }>();
    for (let i = 0; i < targets.length; i += batch) {
      const found = await parentHits(tx, accountId, targets.slice(i, i + batch));
      for (const hit of found) {
        if (!hit.own || !hit.thread) continue;
        if (!hits.has(hit.own) || hit.anchor === hit.own) hits.set(hit.own, hit);
      }
    }
    const seen = new Set<string>();
    const placements = new Map(rows.map((r) => [r.id, r.thread]));
    for (const edge of edges) {
      const hit = hits.get(edge.citedId);
      if (!hit || seen.has(edge.messageId)) continue;
      seen.add(edge.messageId);
      if (hit.thread !== placements.get(edge.messageId)) parents.add(hit.id);
    }
  }
  return { rows, parents: [...parents] };
}

export async function citationWork(db: Tx, accountId: string) {
  const marks = await readPassProgress(db, pass(accountId));
  const cursor = decode(marks.cursor);
  if (marks.doneAt || (cursor.retry && cursor.retry > Date.now())) return null;
  return { marks, cursor };
}

// Drain one page of like work. A partially visited parent needs its own child
// seek, while untouched parents and forward suffixes each support a set read.
function takePending(cursor: Cursor) {
  const queue = cursor.pending ?? [];
  const first = queue[0];
  const offsets = new Map<string, number>();
  if (!first) return;
  if ("child" in first && first.child) {
    queue.shift();
    return { ids: [first.id], reverse: true, after: first.child, offsets };
  }
  const reverse = "child" in first;
  const ids: string[] = [];
  for (const item of queue) {
    if (ids.length === PAGE || "child" in item !== reverse) break;
    if ("child" in item && item.child) break;
    if ("offset" in item) offsets.set(item.id, item.offset);
    ids.push(item.id);
  }
  queue.splice(0, ids.length);
  return { ids, reverse, offsets };
}

export type CitationAttempt = { before: string | null; next: Cursor; ids: string[] };
function progress(cursor: Cursor, now: Date) {
  const done = cursor.scanned && !cursor.pending?.length;
  const state = done ? (cursor.skipped ? { skipped: cursor.skipped } : null) : cursor;
  return { cursor: state ? JSON.stringify(state) : null, doneAt: done ? now : null };
}

/** A failed transaction leaves the previous cursor intact. Keep the exact attempted
 * boundary for bounded retries, including when a later writer has added work. */
export async function citationPage(
  tx: Tx,
  accountId: string,
  candidatesOf: Candidates,
  deadline: number,
  started: (attempt: CitationAttempt) => void,
) {
  const work = await citationWork(tx, accountId);
  if (!work) return;
  const { marks, cursor } = work;
  const pending = takePending(cursor);
  const positions = pending || cursor.scanned ? [] : await page(tx, accountId, cursor.after);
  if (!pending) {
    cursor.after = positions.at(-1) ?? cursor.after;
    cursor.scanned = positions.length < PAGE;
  }
  delete cursor.failures;
  delete cursor.retry;
  const ids = pending ? pending.ids : positions.map((r) => r.id);
  started({ before: marks.cursor, next: cursor, ids });
  const now = new Date();
  await writePassProgress(tx, pass(accountId), {
    startedAt: marks.startedAt ?? now,
    ...progress(cursor, now),
  });
  if (pending?.reverse) return { ids, after: pending.after, rows: [] };
  if (!ids.length) return;
  const { rows, parents } = await indexLetters(tx, accountId, ids, candidatesOf, {
    deadline,
    offsets: pending?.offsets,
  });
  // A suffix owes its newly found parents only. Its own reverse lookup
  // already ran with the original page, possibly with a child seek pending.
  return { ids: pending ? parents : [...new Set([...ids, ...parents])], rows };
}

// A skip discards work, so require positive evidence of a bad value or
// constraint. Transport, failover, lock and unknown failures leave the seek
// untouched, including errors wrapped by the database adapter.
export function citationDataFailure(error: unknown) {
  for (let depth = 0; depth < 8 && error && typeof error === "object"; depth++) {
    const { code, cause } = error as { code?: unknown; cause?: unknown };
    if (cause != null) {
      error = cause;
      continue;
    }
    return (
      typeof code === "string" &&
      (/^(22|23)[0-9A-Z]{3}$/.test(code) || /^SQLITE_(CONSTRAINT|MISMATCH|TOOBIG)(_|$)/.test(code))
    );
  }
  return false;
}

export async function postponeCitations(tx: Tx, accountId: string, attempt: CitationAttempt) {
  const work = await citationWork(tx, accountId);
  // Another worker or a delivery changed this account after rollback.
  if (!work || work.marks.cursor !== attempt.before) return;
  const { cursor } = work;
  const failures = (cursor.failures ?? 0) + 1;
  if (failures >= 3) {
    // Record a cumulative count and only the last skipped page, with no mail content.
    attempt.next.skipped = { count: (cursor.skipped?.count ?? 0) + attempt.ids.length, last: attempt.ids };
    await writePassProgress(tx, pass(accountId), progress(attempt.next, new Date()));
    return;
  }
  cursor.failures = failures;
  cursor.retry = Date.now() + (failures === 1 ? 1 : 15) * 60_000;
  await writePassProgress(tx, pass(accountId), { cursor: JSON.stringify(cursor) });
}
