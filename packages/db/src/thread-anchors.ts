import { and, desc, eq, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import { accountPass, readPassProgress, writePassProgress } from "./pass-progress.js";
import {
  assertThreadStructure,
  lockThreadStructure,
  mergeLockedThreads,
  type ThreadMove,
} from "./thread-merge.js";
import { mailboxes, messageBodies, messages, threads } from "./schema-mail.js";
import { notFailedAuthSql } from "./own-mail.js";
import { recordChanges, type LedgerTx, type Tx } from "./change-log.js";
import { dialect } from "./dialect/index.js";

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
  before?: { date: string | null; id: string };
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
    delete cursor.before;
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
      hash: messages.bodyHash,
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
  /** Only pay for the account-wide hub check on an actual reverse hit. An anchor alone
   * cannot tell how many other conversations reference a reused notification id. */
  async function verdict(tx: Tx, accountId: string, pair: Pair) {
    if (!pair.trusted || !pair.own) return "thread.ambiguous";
    const copies = await tx
      .select({
        thread: messages.threadId,
        from: messages.fromAddress,
        hash: messages.bodyHash,
        trusted: notFailedAuthSql(messages),
      })
      .from(messages)
      .innerJoin(mailboxes, box(accountId))
      .where(and(live(accountId), eq(messages.messageIdHeader, pair.own)));
    if (
      !copies.length ||
      copies.some(
        (c) =>
          !c.trusted ||
          c.thread !== pair.target ||
          c.hash !== pair.hash ||
          c.from.toLowerCase() !== pair.from.toLowerCase(),
      )
    )
      return "thread.ambiguous";

    const d = dialect(tx);
    const reply = d.jsonGet(messageBodies.headers, "in-reply-to");
    const refs = d.jsonGet(messageBodies.headers, "references");
    const needle = JSON.stringify(pair.own).slice(1, -1);
    const contains = (field: typeof reply) =>
      d.name === "pg" ? sql`strpos(${field}::text, ${needle}) > 0` : sql`instr(${field}, ${needle}) > 0`;
    const citing = new Set<string>();
    const domains = new Set<string>();
    let after: string | undefined;
    let proven = false;
    do {
      const rows = await tx
        .select({
          id: messages.id,
          own: messages.messageIdHeader,
          thread: messages.threadId,
          from: messages.fromAddress,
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
            isNotNull(messages.threadId),
            after ? lt(messages.id, after) : undefined,
            sql`(${contains(reply)} or ${contains(refs)})`,
          ),
        )
        .orderBy(desc(messages.id))
        .limit(PAGE);
      for (const child of rows) {
        const candidates = candidatesOf(child.own, child.reply, child.refs);
        const rank = candidates.indexOf(pair.own);
        if (rank < 0) continue;
        citing.add(child.thread!);
        domains.add(domain(child.from));
        if (citing.size > 20 || (domains.size > 1 && [...domains].some((name) => name !== domain(pair.from))))
          return "thread.hub";
        if (child.thread !== pair.source || !child.trusted || proven) continue;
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
        proven = true;
      }
      after = rows.length === PAGE ? rows.at(-1)!.id : undefined;
    } while (after);
    return proven ? null : "thread.ambiguous";
  }

  async function eligible(tx: Tx, accountId: string, pair: Pair) {
    if (!pair.target) return false;
    const refused = await verdict(tx, accountId, pair);
    if (!refused) return true;
    await assertThreadStructure(tx, accountId).audit({ action: refused, payload: { threadId: pair.target } });
    return false;
  }

  /** A later subject match cannot override a refused header link. */
  async function safeAnchorGroup(tx: Tx, accountId: string, group: string[]) {
    assertThreadStructure(tx, accountId);
    const seen = new Set<string>();
    for (const pair of await pairs(tx, accountId, { threads: group })) {
      if (!seen.has(pair.source) && !(await eligible(tx, accountId, pair))) return false;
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
    for (const seed of await pairs(tx, accountId, { messages: ids })) {
      if (checked.has(seed.source)) continue;
      checked.add(seed.source);
      // A previous move in this run can have changed either endpoint.
      const pair = changes.length ? (await pairs(tx, accountId, { messages: [seed.id] }))[0] : seed;
      if (!pair?.target) continue;
      if (!(await eligible(tx, accountId, pair))) continue;
      const moved = await mergeLockedThreads(tx, accountId, pair.target, [pair.source], {
        automatic: true,
        now: new Date(),
        participantLimit,
        remaining: opts.continuation ? undefined : remaining,
      });
      if (!moved) await enqueue(tx, accountId, pair.id);
      else {
        remaining -= moved.rows;
        inlineRemaining.set(tx, remaining);
        changes.push(...moved.changes);
      }
    }
    return changes;
  }

  /** One roster turn. Keyset by the original stored timestamp, including sub-millisecond precision. */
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
        const d = dialect(tx);
        const before = cursor.before;
        const page = (past: ReturnType<typeof and>, limit: number) =>
          tx
            .select({ id: messages.id, date: d.castText(messages.date) })
            .from(messages)
            .where(and(eq(messages.accountId, accountId), isNull(messages.deletedAt), past))
            .orderBy(sql`${messages.date} desc nulls last`, desc(messages.id))
            .limit(limit);
        // Keep each range contiguous in the account/date index, including undated mail.
        const at = d.name === "pg" ? sql`${before?.date ?? null}::timestamptz` : sql`${Number(before?.date)}`;
        const rows =
          before?.date === null
            ? []
            : await page(
                and(
                  isNotNull(messages.date),
                  before ? sql`(${messages.date}, ${messages.id}) < (${at}, ${before.id})` : undefined,
                ),
                PAGE,
              );
        if (rows.length < PAGE) {
          rows.push(
            ...(await page(
              and(isNull(messages.date), before?.date === null ? lt(messages.id, before.id) : undefined),
              PAGE - rows.length,
            )),
          );
        }
        ids.push(...rows.map((r) => r.id));
        if (rows.length < PAGE) cursor.scanned = true;
        else cursor.before = { id: rows.at(-1)!.id, date: rows.at(-1)!.date as string | null };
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
