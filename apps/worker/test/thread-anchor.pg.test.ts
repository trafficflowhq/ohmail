import { randomUUID } from "node:crypto";
import { accountServices } from "../../../packages/services/test/helpers/account-services.js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS,
  accounts,
  auditLog,
  bindDb,
  drafts,
  folderState,
  lockAccountRuleKeys,
  lockThreadStructure,
  mergeLockedThreads,
  mailboxes,
  messageBodies,
  messages,
  passProgress,
  rules,
  threadNotes,
  threads,
  type Tx,
} from "@trafficflow/db";
import { ensureMaintenanceIndexes, runMigrations } from "@trafficflow/db/admin";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { resolveThread } from "@trafficflow/core";
import {
  DrizzleRepo,
  probeThreadAnchors,
  repairThreadAnchors,
  undoWithdrawnThreadAdmissions,
} from "@trafficflow/core/adapters/drizzle-repo";

let owned: ReturnType<typeof makeOwnedDb>;
beforeAll(async () => {
  if (!(await realPgAvailable())) throw new Error("Requires Postgres");
  await runMigrations(PG_TEST_URL);
  owned = makeOwnedDb(PG_TEST_URL);
});
afterAll(async () => {
  await owned?.close();
});

const id = () => randomUUID() + "@" + "example.invalid";
async function split() {
  const db = owned.db,
    accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: "Replies" });
  const [mb] = await db
    .insert(mailboxes)
    .values({
      accountId,
      address: id(),
      provider: "imap",
      organizerRole: "organizer",
      status: "connected",
    })
    .returning();
  const mailboxId = mb!.id;
  const parent = id(),
    root = id(),
    sender = id();
  const thread = async (anchor: string) =>
    (
      await db
        .insert(threads)
        .values({
          accountId,
          subject: "Order",
          rootMessageIdHeader: anchor,
          participants: [],
        })
        .returning()
    )[0]!.id;
  const source = await thread(parent),
    target = await thread(root);
  async function letter(threadId: string | null, own: string, references: string[], fromAddress = sender) {
    const [m] = await db
      .insert(messages)
      .values({
        accountId,
        mailboxId,
        threadId,
        fromAddress,
        messageIdHeader: own,
        bodyHash: randomUUID(),
        dedupKey: randomUUID(),
        subject: "Order",
        nativeLocator: { folder: "INBOX", ref: randomUUID() },
      })
      .returning();
    const headers = { references: references.map((r) => "<" + r + ">") };
    await db.insert(messageBodies).values({ accountId, messageId: m!.id, headers });
    return m!.id;
  }
  await letter(target, root, [], id());
  const reply = id();
  const child = await letter(source, reply, [parent]);
  const middle = await letter(null, parent, [root], id());
  const repo = new DrizzleRepo(db as never);
  const arrive = (locked = true, start?: () => void) =>
    repo.transaction(async (tx) => {
      start?.();
      if (locked) await tx.lockAccountThreadStructure(accountId);
      return resolveThread(tx, {
        accountId,
        messageId: middle,
        messageIdHeader: parent,
        headers: { references: ["<" + root + ">"] },
        subject: "Order",
        participants: [],
        date: null,
        emitMessageUpdate: true,
      });
    });
  const repair = () => repairThreadAnchors(db as unknown as Tx, accountId);
  const membership = async (messageId = child) =>
    (await db.select().from(messages).where(eq(messages.id, messageId)))[0]!.threadId;
  const log = async (action: string) =>
    (
      await db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.accountId, accountId), eq(auditLog.action, action)))
    ).map((r) => r.payload);
  return {
    db,
    accountId,
    mailboxId,
    sender,
    parent,
    root,
    reply,
    source,
    target,
    middle,
    child,
    arrive,
    repair,
    membership,
    log,
    letter,
    thread,
  };
}

it("requires a structure lock before resolving even a single letter", async () => {
  const s = await split();
  await expect(s.arrive(false)).rejects.toThrow(/structure lock/);
});

it("repairs a split once on an empty sync and records only the moved ids", async () => {
  const s = await split();
  await s.db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  await s.repair();
  expect(await s.membership()).toBe(s.target);
  await s.repair();
  expect(await s.log("thread.merged")).toEqual([
    { threadId: s.target, sourceThreadIds: [s.source], messageIds: [s.child] },
  ]);
});

it.each(["many", "domains", "branch", "failed"])("isolates and counts unsafe links (%s)", async (reason) => {
  const s = await split();
  if (reason === "many") {
    const edge = await split();
    await edge.letter(edge.target, id(), [edge.parent], randomUUID() + "@" + "other.invalid");
    for (let i = 0; i < 20; i++) await edge.letter(await edge.thread(id()), id(), [edge.parent]);
    await edge.arrive();
    expect(await edge.membership()).toBe(edge.target);
    expect(await edge.log("thread.hub")).toHaveLength(0);
    for (let i = 0; i < 21; i++) await s.letter(await s.thread(id()), id(), [s.parent]);
  } else if (reason === "domains") {
    const outside = randomUUID() + "@" + "other.invalid";
    await s.db.update(messages).set({ fromAddress: outside }).where(eq(messages.id, s.child));
    await s.letter(await s.thread(id()), id(), [s.parent], outside);
  } else if (reason === "branch") {
    const nearer = id();
    await s.letter(s.source, nearer, []);
    await s.db
      .update(messageBodies)
      .set({ headers: { references: ["<" + s.parent + "> <" + nearer + ">"] } })
      .where(eq(messageBodies.messageId, s.child));
  } else await s.db.update(messages).set({ authVerdict: "fail" }).where(eq(messages.id, s.middle));
  await s.arrive();
  expect(await s.membership()).toBe(s.source);
  expect(
    await s.log(reason === "domains" || reason === "many" ? "thread.hub" : "thread.ambiguous"),
  ).toHaveLength(1);
});

it("queues the whole source above the inline bound and resumes after the pass finished", async () => {
  const s = await split();
  await s.db
    .insert(passProgress)
    .values({ accountId: s.accountId, subjectId: s.accountId, job: "thread_anchors", doneAt: new Date() });
  await s.db
    .insert(threadNotes)
    .values(
      Array.from({ length: 499 }, () => ({ accountId: s.accountId, threadId: s.source, body: "note" })),
    );
  await s.db.insert(drafts).values({
    accountId: s.accountId,
    mailboxId: s.mailboxId,
    threadId: s.source,
    subject: "Draft",
    body: "Text",
    status: "draft",
  });
  await s.arrive();
  expect(await s.membership(s.middle)).toBe(s.target);
  expect(await s.membership()).toBe(s.source);
  const [mark] = await s.db
    .select()
    .from(passProgress)
    .where(and(eq(passProgress.accountId, s.accountId), eq(passProgress.job, "thread_anchors")));
  expect(mark?.cursor).toContain(s.middle);
  await s.repair();
  expect(await s.membership()).toBe(s.target);
  expect(await s.db.select().from(threadNotes).where(eq(threadNotes.threadId, s.target))).toHaveLength(499);
  expect(await s.db.select().from(drafts).where(eq(drafts.threadId, s.target))).toHaveLength(1);
});

it("carries a provisional admission through a merge so withdrawal can undo it", async () => {
  const s = await split();
  const { db, accountId, child, source, target } = s;
  await db.insert(rules).values({
    accountId,
    kind: "sender",
    match: s.sender,
    destination: "INBOX",
    priority: 5,
    admittedThreadId: source,
  });
  await db.insert(folderState).values({
    accountId,
    messageId: child,
    desiredFolder: "INBOX",
    observedFolder: "INBOX",
    lastSetBy: "us",
    reconcileStatus: "reconciled",
    conflict: false,
    admissionThreadId: source,
  });
  await db.insert(auditLog).values({
    accountId,
    action: "screener.thread_admitted",
    payload: { threadId: source, messageId: child },
  });
  await s.arrive();
  const placement = async () =>
    (await db.select().from(folderState).where(eq(folderState.messageId, child)))[0]!;
  expect((await placement()).admissionThreadId).toBe(target);
  expect((await db.select().from(rules).where(eq(rules.accountId, accountId)))[0]!.admittedThreadId).toBe(
    target,
  );
  expect(await s.log("screener.thread_admitted")).toEqual([{ threadId: target, messageId: child }]);
  expect(
    await undoWithdrawnThreadAdmissions(bindDb(db, { account: accountId }) as unknown as Tx, accountId, {
      threadId: target,
    }),
  ).toBe(1);
  expect((await placement()).desiredFolder).toBe("ohmail/Screener");
});

it("uses the same case normalization for an early reply as for a forward match", async () => {
  const s = await split();
  const exact = "Mixed" + s.parent;
  await s.db.update(threads).set({ rootMessageIdHeader: exact }).where(eq(threads.id, s.source));
  await s.db.update(messages).set({ messageIdHeader: exact }).where(eq(messages.id, s.middle));
  await s.db
    .update(messageBodies)
    .set({ headers: { references: ["<" + exact + ">"] } })
    .where(eq(messageBodies.messageId, s.child));
  await s.db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  await s.repair();
  expect(await s.membership()).toBe(s.target);
  const different = await split();
  await different.db
    .update(messageBodies)
    .set({ headers: { references: ["<" + different.parent.toUpperCase() + ">"] } })
    .where(eq(messageBodies.messageId, different.child));
  await different.arrive();
  expect(await different.membership()).toBe(different.source);
  expect(await different.log("thread.ambiguous")).toHaveLength(1);
});

it("joins both parties when the peer answered before the missing parent arrived", async () => {
  const s = await split();
  await s.db
    .update(messages)
    .set({ fromAddress: randomUUID() + "@" + "other.invalid" })
    .where(eq(messages.id, s.child));
  const answer = await s.letter(s.source, id(), [s.root, s.parent, s.reply]);
  await s.arrive();
  for (const message of [s.middle, s.child, answer]) expect(await s.membership(message)).toBe(s.target);
  expect(await s.log("thread.merged")).toHaveLength(1);
  expect(await s.log("thread.hub")).toHaveLength(0);
});

it("repairs trusted copies with a rewritten sender and a provider footer in a second mailbox", async () => {
  const s = await split();
  const { db, accountId } = s;
  const [other] = await db
    .insert(mailboxes)
    .values({ accountId, address: id(), provider: "imap" })
    .returning();
  await db.update(messages).set({ threadId: s.target, fromName: "Sender" }).where(eq(messages.id, s.middle));
  await db.update(messageBodies).set({ text: "Hello" }).where(eq(messageBodies.messageId, s.middle));
  const copy = await s.letter(s.target, s.parent, [s.root], randomUUID() + "@" + "list.invalid");
  await db
    .update(messages)
    .set({ mailboxId: other!.id, fromName: "Sender via list" })
    .where(eq(messages.id, copy));
  await db
    .update(messageBodies)
    .set({ text: "Hello with a list footer" })
    .where(eq(messageBodies.messageId, copy));
  await s.repair();
  expect(await s.membership()).toBe(s.target);
  expect(await s.log("thread.ambiguous")).toHaveLength(0);
});

it("pages only split anchors, finishes sparse accounts and resumes after a full page", async () => {
  const s = await split();
  const { db, accountId } = s;
  await db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  for (let i = 0; i < 100; i++) {
    const anchor = id();
    await s.letter(await s.thread(anchor), id(), [anchor]);
    await s.letter(s.target, anchor, [s.root]);
  }
  const done = async () =>
    (
      await db
        .select()
        .from(passProgress)
        .where(and(eq(passProgress.accountId, accountId), eq(passProgress.job, "thread_anchors")))
    )[0]!.doneAt;
  await s.repair();
  expect(await s.log("thread.merged")).toHaveLength(100);
  expect(await done()).toBeNull();
  await s.repair();
  expect(await s.log("thread.merged")).toHaveLength(101);
  expect(await done()).not.toBeNull();
}, 60000);

it("commits a slow anchor verdict and resumes the remaining parents without rescanning", async () => {
  const s = await split();
  await s.db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  const parent = id();
  const other = await s.thread(parent);
  const child = await s.letter(other, id(), [parent]);
  const disputed = await s.letter(s.target, parent, [s.root]);
  await s.db.update(messages).set({ authVerdict: "fail" }).where(inArray(messages.id, [disputed, s.middle]));
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const compile = PgDialect.prototype.sqlToQuery;
  const slow = vi.spyOn(PgDialect.prototype, "sqlToQuery").mockImplementation(function (
    this: PgDialect,
    ...args
  ) {
    const query = compile.apply(this, args);
    if (query.sql.includes('insert into "audit_log"')) now += 300;
    return query;
  });
  try {
    expect(await s.repair()).toBe(true);
    expect(await s.log("thread.ambiguous")).toHaveLength(1);
  } finally {
    slow.mockRestore();
    clock.mockRestore();
  }
  await s.repair();
  expect(await s.log("thread.ambiguous")).toHaveLength(2);
  expect(await s.membership()).toBe(s.source);
  expect(await s.membership(child)).toBe(other);
});

it("records a refused pair only once across repeated probes", async () => {
  const s = await split();
  await s.db
    .update(messages)
    .set({ threadId: s.target, authVerdict: "fail" })
    .where(eq(messages.id, s.middle));
  for (let attempt = 0; attempt < 2; attempt++) {
    await s.db.transaction(async (raw) => {
      const tx = raw as unknown as Tx;
      await lockThreadStructure(tx, s.accountId);
      await probeThreadAnchors(tx, s.accountId, [s.middle]);
    });
  }
  expect(await s.membership()).toBe(s.source);
  expect(await s.log("thread.ambiguous")).toHaveLength(1);
});

let store: ReturnType<typeof seedStore> | undefined;
async function seedStore() {
  const s = await split();
  const other = await split();
  const groups: { accountId: string; filler: string }[] = [];
  const seed = async (a: typeof s, n: number) => {
    for (let offset = 0; offset < n; offset += 25000) {
      const filler = await a.thread(id());
      await a.db
        .execute(sql`insert into messages (account_id, mailbox_id, thread_id, message_id_header, body_hash, dedup_key, date)
      select ${a.accountId}, ${a.mailboxId}, ${filler}, 'letter-' || g, md5(g::text), md5(g::text), now()
      from generate_series(${offset + 1}::int,${Math.min(offset + 25000, n)}::int) g`);
      groups.push({ accountId: a.accountId, filler });
    }
  };
  await seed(other, 200000);
  await seed(s, 100000);
  await s.db.execute(sql`analyze messages`);
  // In this analyzed fixture, load bodies after the message population is
  // complete so foreign key checks see the full distribution.
  for (const { accountId, filler } of groups) {
    await s.db.execute(sql`insert into message_bodies (message_id,account_id,headers)
      select id,account_id,jsonb_build_object('references',jsonb_build_array('<root-' || id || '>','<parent-' || id || '>'),
      'in-reply-to',jsonb_build_array('<parent-' || id || '>'),
      'received',(select string_agg(md5(id::text || k), '') from generate_series(1,60) k)) from messages
      where account_id=${accountId} and thread_id=${filler}`);
  }
  await s.db.execute(sql`analyze message_bodies`);
  return s;
}

it("bounds one reverse hit under the structure lock in a large shared store", async () => {
  const s = await (store ??= seedStore());
  const queries = vi.spyOn(PgDialect.prototype, "sqlToQuery");
  let started = 0;
  try {
    await s.arrive(true, () => {
      started = performance.now();
    });
    const elapsed = performance.now() - started;
    const index = queries.mock.results.findIndex(
      (r) => r.type === "return" && r.value.sql.includes("limit 2000"), // the recent window; its headers follow in parts
    );
    console.info("Reverse hit through commit (ms)", elapsed);
    expect(await s.membership()).toBe(s.target);
    expect(elapsed).toBeLessThan(250);
    expect(index).toBeGreaterThanOrEqual(0);
    const statement = queries.mock.calls[index]![0];
    const plan = await s.db.execute(sql`explain ${statement}`);
    const text = JSON.stringify(plan);
    expect(text).toContain("messages_account_msg_order_idx");
    expect(text).not.toContain("messages_pkey");
  } finally {
    queries.mockRestore();
  }
}, 180000);

it("joins a dense newest-first run under the structure lock in a large shared store", async () => {
  const s = await (store ??= seedStore());
  const ids: string[] = [];
  const groups: string[][] = [];
  for (let chain = 0; chain < 25; chain++) {
    const headers = Array.from({ length: 5 }, id);
    const group: string[] = [];
    for (let i = 0; i < 4; i++) {
      const parent = headers[i + 1]!;
      group.push(await s.letter(await s.thread(parent), headers[i]!, [parent]));
    }
    ids.push(...group);
    groups.push(group);
  }
  let start = 0;
  const changes = await s.db.transaction(async (raw) => {
    const tx = raw as unknown as Tx;
    await lockThreadStructure(tx, s.accountId);
    start = performance.now();
    return probeThreadAnchors(tx, s.accountId, ids);
  });
  const elapsed = performance.now() - start;
  console.info("Dense run through commit (ms)", elapsed);
  expect(changes.filter((c) => c.op === "delete")).toHaveLength(75);
  expect(
    (await s.log("thread.merged")).filter((event) =>
      (event as { messageIds: string[] }).messageIds.some((m) => ids.includes(m)),
    ),
  ).toHaveLength(75);
  for (const group of groups) {
    const memberships = await Promise.all(group.map((m) => s.membership(m)));
    expect(new Set(memberships).size).toBe(1);
  }
  expect(elapsed).toBeLessThan(300);
}, 180000);

async function deliver(
  s: Awaited<ReturnType<typeof split>>,
  own: string | null,
  refs: string[],
  mailboxId?: string,
) {
  const messageId = await s.letter(null, own ?? id(), refs);
  if (mailboxId) await s.db.update(messages).set({ mailboxId }).where(eq(messages.id, messageId));
  if (!own) await s.db.update(messages).set({ messageIdHeader: null }).where(eq(messages.id, messageId));
  const repo = new DrizzleRepo(s.db as never);
  await repo.transaction(async (tx) => {
    await tx.lockAccountThreadStructure(s.accountId, own);
    await resolveThread(tx, {
      accountId: s.accountId,
      messageId,
      messageIdHeader: own,
      headers: { references: refs.map((r) => "<" + r + ">") },
      date: null,
      participants: [],
      subject: "Reply",
      emitMessageUpdate: false,
    });
  });
  return messageId;
}

it("finds the nearest stored reference beyond the first hundred in either direction", async () => {
  const s = await split();
  const late = id();
  const tail = Array.from({ length: 205 }, id);
  const early = await deliver(s, id(), [id(), late, ...tail]);
  const forward = await deliver(s, id(), [id(), s.root, ...tail]);
  expect(await s.membership(forward)).toBe(s.target);
  await deliver(s, late, []);
  expect(await s.membership(early)).not.toBeNull();
  expect(await s.membership(early)).toBe(
    (await s.db.select().from(messages).where(eq(messages.messageIdHeader, late)))[0]!.threadId,
  );
});

it("finds a child with no own id even when its anchor is missing", async () => {
  const s = await split();
  const child = await deliver(s, null, [id(), s.parent]);
  await s.arrive();
  expect(await s.membership(child)).toBe(s.target);
});

it("follows the citing message after its root has been merged away", async () => {
  const s = await split();
  const late = id();
  const child = await deliver(s, id(), [id(), late]);
  const old = await s.membership(child);
  const survivor = await s.thread(id());
  await s.db.transaction(async (raw) => {
    const tx = raw as unknown as Tx;
    await lockThreadStructure(tx, s.accountId);
    await mergeLockedThreads(tx, s.accountId, survivor, [old!], {
      automatic: true,
      now: new Date(),
      participantLimit: 100,
    });
  });
  await deliver(s, late, [s.root]);
  expect(await s.membership(child)).toBe(s.target);
  const pending = await s.db
    .select({ id: passProgress.subjectId })
    .from(passProgress)
    .where(and(eq(passProgress.accountId, s.accountId), eq(passProgress.job, "thread_cleanup")));
  expect(pending.some((row) => row.id === survivor)).toBe(true);
  await s.repair();
  expect(await s.db.select().from(threads).where(eq(threads.id, survivor))).toHaveLength(0);
});

it("uses the richer chain of two equivalent deliveries without collapsing either copy", async () => {
  const s = await split();
  const own = id();
  const first = await deliver(s, own, []);
  const [original] = await s.db.select().from(messages).where(eq(messages.id, first));
  const [secondBox] = await s.db
    .insert(mailboxes)
    .values({ accountId: s.accountId, address: id(), provider: "imap" })
    .returning();
  const second = await s.letter(null, own, [s.root]);
  await s.db
    .update(messages)
    .set({ bodyHash: original!.bodyHash, mailboxId: secondBox!.id })
    .where(eq(messages.id, second));
  await s.repair();
  expect(await s.membership(second)).toBe(s.target);
  expect(await s.membership(first)).toBe(s.target);
});

it("isolates a reused own id without stealing replies from the anchored letter", async () => {
  const s = await split();
  const collision = await deliver(s, s.root, []);
  expect(await s.membership(collision)).not.toBe(s.target);
  const reply = await deliver(s, id(), [s.root]);
  expect(await s.membership(reply)).toBe(s.target);
  await s.repair();
  expect(await s.membership(collision)).not.toBe(s.target);
  expect(await s.membership(reply)).toBe(s.target);
});

it("repairs a historical non-anchor split after the anchor pass has finished", async () => {
  const s = await split();
  await s.db
    .insert(passProgress)
    .values({ accountId: s.accountId, subjectId: s.accountId, job: "thread_anchors", doneAt: new Date() });
  const child = await s.letter(await s.thread(id()), id(), [id(), s.root]);
  await s.repair();
  expect(await s.membership(child)).toBe(s.target);
  const merges = await s.log("thread.merged");
  await s.repair();
  expect(await s.log("thread.merged")).toEqual(merges);
});

it("continues an oversized citation list and removes its rows on erasure", async () => {
  const s = await split();
  const parent = id();
  const child = await deliver(s, id(), [id(), parent, ...Array.from({ length: 650 }, id)]);
  const arriving = await deliver(s, parent, []);
  for (let i = 0; i < 5; i++) await s.repair();
  expect(await s.membership(child)).toBe(await s.membership(arriving));
  const count = async () =>
    Number(
      (
        await s.db.execute(sql`select count(*) as n from message_thread_citations where message_id=${child}`)
      )[0]!.n,
    );
  expect(await count()).toBe(652);
  await s.db.delete(messageBodies).where(eq(messageBodies.messageId, child));
  await s.db.delete(messages).where(eq(messages.id, child));
  expect(await count()).toBe(0);
});

type World = Awaited<ReturnType<typeof split>>;

async function secondMailbox(s: World) {
  const [box] = await s.db
    .insert(mailboxes)
    .values({ accountId: s.accountId, address: id(), provider: "imap" })
    .returning();
  return box!.id;
}

it("keeps both deliveries and their replies together after a footer changes the body", async () => {
  const s = await split();
  const own = id(),
    answer = id();
  const first = await deliver(s, own, []);
  const second = await deliver(s, own, [], await secondMailbox(s));
  const target = await s.membership(first);
  const reply = await deliver(s, answer, [own]);
  const next = await deliver(s, id(), [own, answer]);
  expect(target).not.toBeNull();
  for (const message of [second, reply, next]) expect(await s.membership(message)).toBe(target);
  await s.repair();
  for (const message of [first, second, reply, next]) expect(await s.membership(message)).toBe(target);
});

it("prefers the anchored copy before repair and recovers the historical split", async () => {
  const s = await split();
  const own = id(),
    target = await s.thread(own);
  const first = await s.letter(target, own, []);
  const second = await s.letter(await s.thread(id()), own, []);
  await s.db
    .update(messages)
    .set({ mailboxId: await secondMailbox(s) })
    .where(eq(messages.id, second));
  const stranded = await s.letter(await s.thread(id()), id(), [own]);
  const reply = await deliver(s, id(), [own]);
  expect(await s.membership(reply)).toBe(target);
  await s.repair();
  for (const message of [first, second, stranded, reply]) expect(await s.membership(message)).toBe(target);
});

it("continues past a disputed candidate without an anchor to the nearer valid ancestor", async () => {
  const s = await split();
  const repeated = id();
  await s.letter(await s.thread(id()), repeated, []);
  await s.letter(await s.thread(id()), repeated, [], id());
  const reply = await deliver(s, id(), [id(), s.root, repeated]);
  expect(await s.membership(reply)).toBe(s.target);
});

const citationProgress = async (accountId: string) =>
  (
    await owned.db
      .select()
      .from(passProgress)
      .where(and(eq(passProgress.accountId, accountId), eq(passProgress.job, "thread_citations")))
  )[0];

async function finishAnchors(accountId: string) {
  await owned.db
    .insert(passProgress)
    .values({ accountId, subjectId: accountId, job: "thread_anchors", doneAt: new Date() });
}

it("finishes a hub page with long chains without ever rewinding the walk", async () => {
  const s = await split();
  await finishAnchors(s.accountId);
  const hub = id();
  const now = Date.now();
  async function put(own: string, refs: string[], age: number, sender: string) {
    const message = await s.letter(await s.thread(id()), own, refs, sender);
    await s.db
      .update(messages)
      .set({ date: new Date(now - age * 1000) })
      .where(eq(messages.id, message));
  }
  for (let i = 0; i < 150; i++) await put(id(), [hub], i + 1, id());
  await put(hub, [], 200, randomUUID() + "@" + "other.invalid");
  for (let i = 0; i < 80; i++) await put(id(), Array.from({ length: 12 }, id), i + 201, id());
  let prior = Infinity;
  for (let turn = 0; turn < 18; turn++) {
    await s.repair();
    const mark = await citationProgress(s.accountId);
    if (mark?.doneAt) {
      expect((await s.log("thread.hub")).length).toBeGreaterThan(0);
      const [count] = await s.db.execute(
        sql`select count(*) as n from message_thread_citations where account_id = ${s.accountId}`,
      );
      expect(Number(count!.n)).toBe(150 + 80 * 12 + 2);
      return;
    }
    const cursor = JSON.parse(mark!.cursor!);
    expect(cursor.after).toBeDefined();
    const time = cursor.after.date ? Date.parse(cursor.after.date) : -Infinity;
    expect(time).toBeLessThanOrEqual(prior);
    prior = time;
  }
  expect.fail("the bounded walk did not finish");
}, 90000);

it("pauses a named account or the fleet before taking a repair slot", async () => {
  const s = await split();
  const take = vi.fn(async () => true);
  try {
    for (const paused of ["*", [randomUUID(), s.accountId].join(",")]) {
      vi.stubEnv("OHMAIL_PAUSE_THREAD_REPAIR", paused);
      await repairThreadAnchors(s.db as never, s.accountId, take);
      expect(take.mock.calls.length).toBe(0);
      expect(await citationProgress(s.accountId)).toBeUndefined();
    }
    vi.stubEnv("OHMAIL_PAUSE_THREAD_REPAIR", randomUUID());
    await repairThreadAnchors(s.db as never, s.accountId, take);
    expect(take.mock.calls.length).toBeGreaterThan(0);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("probes the account and header index once per distinct target on a new account", async () => {
  if (!store) {
    const old = await split();
    await old.db
      .execute(sql`insert into messages(account_id,mailbox_id,thread_id,message_id_header,body_hash,dedup_key,date)
      select ${old.accountId},${old.mailboxId},${old.target},'old-'||g,md5(g::text),md5(g::text),now()
      from generate_series(1,5000) g`);
    await old.db.execute(sql`analyze messages`);
    await old.db.execute(sql`analyze message_bodies`);
  }
  const s = await split();
  await finishAnchors(s.accountId);
  await s.letter(s.target, id(), Array.from({ length: 70 }, id));
  const queries = vi.spyOn(PgDialect.prototype, "sqlToQuery");
  try {
    await s.repair();
    const index = queries.mock.results.findIndex(
      (r) =>
        r.type === "return" &&
        (r.value.sql.includes("jsonb_array_elements_text") ||
          r.value.sql.includes('"message_id_header" in (')),
    );
    expect(index).toBeGreaterThanOrEqual(0);
    const statement = queries.mock.calls[index]![0];
    const plan = await s.db.execute(sql`explain (format json) ${statement}`);
    const text = JSON.stringify(plan);
    expect(text.includes("messages_account_message_id_header_idx")).toBe(true);
    expect(/"Index Cond":"[^"]*account_id[^"]*message_id_header = [^"]*target/.test(text)).toBe(true);
  } finally {
    queries.mockRestore();
  }
}, 180000);

it("yields after a slow index write and resumes the outstanding reverse work", async () => {
  const s = await split();
  await finishAnchors(s.accountId);
  await s.db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const compile = PgDialect.prototype.sqlToQuery;
  const slow = vi.spyOn(PgDialect.prototype, "sqlToQuery").mockImplementation(function (
    this: PgDialect,
    ...args
  ) {
    const result = compile.apply(this, args);
    if (result.sql.includes('insert into "message_thread_citations"')) now += 300;
    return result;
  });
  try {
    expect(await s.repair()).toBe(true);
    expect((await citationProgress(s.accountId))?.doneAt).toBeNull();
    expect(await s.membership()).toBe(s.source);
  } finally {
    slow.mockRestore();
    clock.mockRestore();
  }
  await s.repair();
  expect(await s.membership()).toBe(s.target);
  expect((await citationProgress(s.accountId))?.doneAt).toBeTruthy();
});

it("does not spend page retries on database or network outages", async () => {
  const s = await split();
  await finishAnchors(s.accountId);
  const compile = PgDialect.prototype.sqlToQuery;
  let code: string | undefined;
  const fault = vi.spyOn(PgDialect.prototype, "sqlToQuery").mockImplementation(function (
    this: PgDialect,
    ...args
  ) {
    const result = compile.apply(this, args);
    if (result.sql.includes('insert into "message_thread_citations"'))
      throw new Error("unavailable", { cause: Object.assign(new Error("connection lost"), { code }) });
    return result;
  });
  try {
    for (code of ["08006", "ECONNRESET", "CONNECTION_CLOSED", "57014", "40001", "SQLITE_BUSY", undefined]) {
      await expect(s.repair()).rejects.toThrow("unavailable");
      expect(await citationProgress(s.accountId)).toBeUndefined();
    }
  } finally {
    fault.mockRestore();
  }
  await s.repair();
  expect((await citationProgress(s.accountId))?.doneAt).toBeTruthy();
});

it("records a repeatedly failing page and finishes the next one", async () => {
  const s = await split();
  await finishAnchors(s.accountId);
  for (let i = 0; i < 105; i++) await s.letter(s.target, id(), [s.root]);
  const time = Date.now();
  const clock = vi.spyOn(Date, "now");
  const compile = PgDialect.prototype.sqlToQuery;
  const fault = vi.spyOn(PgDialect.prototype, "sqlToQuery").mockImplementation(function (
    this: PgDialect,
    ...args
  ) {
    const result = compile.apply(this, args);
    if (result.sql.includes('insert into "message_thread_citations"'))
      throw Object.assign(new Error("synthetic page fault"), { code: "22001" });
    return result;
  });
  try {
    for (const minute of [0, 1, 16]) {
      clock.mockReturnValue(time + minute * 60000);
      await expect(s.repair()).rejects.toThrow("synthetic page fault");
      if (minute < 16) {
        const mark = await citationProgress(s.accountId);
        const retry = time + (minute === 0 ? 1 : 16) * 60000;
        expect(JSON.parse(mark!.cursor!).retry).toBe(retry);
        clock.mockReturnValue(retry - 1);
        expect(await s.repair()).toBe(false);
        expect((await citationProgress(s.accountId))?.cursor).toBe(mark!.cursor);
      }
    }
  } finally {
    fault.mockRestore();
    clock.mockRestore();
  }
  const mark = await citationProgress(s.accountId);
  expect(JSON.parse(mark!.cursor!).skipped?.count).toBe(100);
  await s.repair();
  const done = await citationProgress(s.accountId);
  expect(done?.doneAt).toBeTruthy();
  expect(JSON.parse(done!.cursor!).skipped.last).toHaveLength(100);
  const [count] = await s.db.execute(
    sql`select count(*) as n from message_thread_citations where account_id = ${s.accountId}`,
  );
  expect(Number(count!.n)).toBeGreaterThan(0);
}, 60000);

it("probes headers by message on the page, verdict, copy and direct repair paths", async () => {
  await checkRepairReads(false);
}, 60000);

async function checkRepairReads(checkPlans: boolean) {
  const single = await split();
  await single.db.update(messages).set({ threadId: single.target }).where(eq(messages.id, single.middle));
  const copies = await split();
  const own = id();
  await copies.letter(await copies.thread(own), own, []);
  await copies.letter(await copies.thread(id()), own, []);
  const batch = await split();
  for (let i = 0; i < 2; i++) {
    const parent = id();
    await batch.letter(await batch.thread(parent), id(), [parent]);
    await batch.letter(batch.target, parent, [batch.root]);
  }
  const queries = vi.spyOn(PgDialect.prototype, "sqlToQuery");
  try {
    for (const account of [single, copies, batch]) await account.repair();
    const reads = new Set<string>();
    for (const result of queries.mock.results) {
      if (result.type !== "return") continue;
      const statement = result.value.sql;
      if (statement.includes("message_bodies") && statement.includes('as "reply"')) reads.add(statement);
    }
    if (checkPlans) {
      const seen = new Set<string>();
      for (const [i, result] of [...queries.mock.results].entries()) {
        if (result.type !== "return") continue;
        const statement = result.value.sql;
        const body = reads.has(statement);
        const parents = statement.startsWith("select") && statement.includes('"message_id_header" in (');
        if ((!body && !parents) || seen.has(statement)) continue;
        seen.add(statement);
        const plan = await owned.db.execute(
          sql`explain (analyze, buffers, format json) ${queries.mock.calls[i]![0]}`,
        );
        const text = JSON.stringify(plan);
        if (body) {
          expect(/"Index Cond":"[^"]*message_id = /.test(text)).toBe(true);
        } else {
          expect(/"Index Cond":"[^"]*message_id_header = /.test(text)).toBe(true);
        }
      }
      expect(seen.size).toBeGreaterThan(reads.size);
    }
    expect(reads.size).toBeGreaterThanOrEqual(4);
    for (const statement of reads)
      expect(
        statement.includes("join lateral") &&
          statement.includes('where message_id = "messages"."id" and account_id ='),
      ).toBe(true);
  } finally {
    queries.mockRestore();
  }
}

it("limits statements in the anchor, citation and cleanup transactions", async () => {
  const s = await split();
  const observed: boolean[] = [];
  await repairThreadAnchors(s.db as never, s.accountId, async (tx) => {
    const [row] = await tx.execute(
      sql`select current_setting('statement_timeout')::interval = interval '2 seconds' as limited`,
    );
    observed.push(row!.limited === true);
    return true;
  });
  expect(observed).toEqual([true, true, true]);
});

it("rolls back a timed out citation insert and retries without charging the page", async () => {
  const s = await split();
  await finishAnchors(s.accountId);
  const compile = PgDialect.prototype.sqlToQuery;
  const slow = vi.spyOn(PgDialect.prototype, "sqlToQuery").mockImplementation(function (
    this: PgDialect,
    ...args
  ) {
    const result = compile.apply(this, args);
    if (result.sql.includes('insert into "message_thread_citations"'))
      result.sql += " returning (select pg_sleep(3))";
    return result;
  });
  try {
    await expect(s.repair()).rejects.toMatchObject({ code: "57014" });
  } finally {
    slow.mockRestore();
  }
  expect(await citationProgress(s.accountId)).toBeUndefined();
  const [row] = await s.db.execute(
    sql`select count(*) as n from message_thread_citations where account_id = ${s.accountId}`,
  );
  expect(Number(row!.n)).toBe(0);
  await s.repair();
  const mark = await citationProgress(s.accountId);
  expect(mark?.doneAt).toBeTruthy();
  expect(mark?.cursor).toBeNull();
}, 15000);

// The benchmark owns an isolated test database. Freeze statistics before
// importing a new tenant, and restore the table options even on failure.
async function freezeStore(freeze: boolean) {
  await owned.db.transaction(async (tx) => {
    const option = freeze ? sql`set (autovacuum_enabled = false)` : sql`reset (autovacuum_enabled)`;
    await tx.execute(sql`alter table messages ${option}`);
    await tx.execute(sql`alter table message_bodies ${option}`);
    await tx.execute(sql`alter table message_thread_citations ${option}`);
    await tx.execute(sql`alter table threads ${option}`);
  });
}

async function matureStore() {
  const old = await split();
  const groups = [];
  for (let page = 0; page < 40; page++) {
    const group = await old.thread(id());
    groups.push(group);
    await old.db
      .execute(sql`insert into messages(account_id,mailbox_id,thread_id,message_id_header,body_hash,dedup_key,date)
      select ${old.accountId},${old.mailboxId},${group},'previous-'||g,md5(g::text),md5(g::text),now()
      from generate_series(${page * 10000 + 1}::int,${(page + 1) * 10000}::int) g`);
  }
  await old.db.execute(sql`analyze messages`);
  for (const group of groups) {
    await old.db.execute(sql`insert into message_bodies(message_id,account_id,headers)
      select id,account_id,jsonb_build_object('references',jsonb_build_array('<older-'||id||'>'))
      from messages where account_id=${old.accountId} and thread_id=${group}`);
    await old.db.execute(sql`insert into message_thread_citations(account_id,message_id,cited_id,priority)
      select account_id,id,'older-'||id,0 from messages where account_id=${old.accountId} and thread_id=${group}`);
  }
  await old.db.execute(sql`analyze message_bodies`);
  await old.db.execute(sql`analyze message_thread_citations`);
  await old.db.execute(sql`analyze threads`);
}

// The regular test checks work per turn and the exact restart position.
// Set OHMAIL_CITATION_BENCH to large for refreshed statistics or stale
// for a mature store without any refresh during or after the new import.
it("resumes an eight-reference walk after reconnecting without a turn per spilled letter", async () => {
  const mode = process.env.OHMAIL_CITATION_BENCH;
  if (mode !== "stale") return walkReferences(mode);
  await freezeStore(true);
  try {
    await matureStore();
    await checkRepairReads(true);
    await walkReferences(mode);
  } finally {
    await freezeStore(false);
  }
}, 1200000);

async function walkReferences(mode: string | undefined) {
  const s = await split();
  const { accountId, mailboxId } = s;
  await finishAnchors(accountId);
  const size = mode === "large" || mode === "stale" ? 200000 : 1000;
  for (let off = 0; off < size; off += 10000) {
    const thread = await s.thread(id());
    await owned.db
      .execute(sql`insert into messages(account_id,mailbox_id,thread_id,message_id_header,body_hash,dedup_key,date)
      select ${accountId},${mailboxId},${thread},'delivery-'||g,md5(g::text),md5(g::text),
        date_trunc('day',now()) - (g / 3) * interval '1 microsecond'
      from generate_series(${off + 1}::int,${Math.min(size, off + 10000)}::int) g`);
    await owned.db.execute(sql`insert into message_bodies(message_id,account_id,headers)
      select id,account_id,jsonb_build_object('references',
        (select jsonb_agg('<ref-'||k||'-'||id||'>' order by k) from generate_series(1,8) k),
        'in-reply-to',jsonb_build_array('<ref-8-'||id||'>'))
      from messages where account_id=${accountId} and thread_id=${thread}`);
  }
  if (mode === "large") {
    // Model a pre-existing account. The bulk seed can outrun automatic
    // statistics collection and make a fresh mailbox look nearly empty.
    await owned.db.execute(sql`analyze messages`);
    await owned.db.execute(sql`analyze message_bodies`);
  }
  const count = async () =>
    Number(
      (
        await owned.db.execute(
          sql`select count(*) as n from message_thread_citations where account_id=${accountId}`,
        )
      )[0]!.n,
    );
  const stats = async () => {
    if (size > 1000) {
      const rows = await owned.db
        .execute(sql`select relname, n_mod_since_analyze, autoanalyze_count from pg_stat_user_tables
        where relname in ('messages', 'message_bodies', 'message_thread_citations') order by relname`);
      console.info("CITATION stats", JSON.stringify(rows));
    }
  };
  await stats();
  const pg = new PgDialect();
  const holds: number[] = [];
  const start = performance.now();
  let walk = 0;
  let previous: string | null = null;
  for (let turn = 1; turn <= size / 50 + 1; turn++) {
    const began = performance.now();
    let locked = 0;
    const more = await repairThreadAnchors(owned.db as never, accountId, async (tx) => {
      const raw = tx as unknown as { execute(q: import("drizzle-orm").SQL): Promise<unknown> };
      const exec = raw.execute.bind(raw);
      raw.execute = async (q) => {
        const shape = pg.sqlToQuery(q);
        const result = await exec(q);
        if (
          /pg_(?:try_)?advisory_xact_lock/.test(shape.sql) &&
          Number(shape.params[0]) === ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS
        )
          locked = performance.now();
        return result;
      };
      return true;
    });
    const end = performance.now();
    walk += end - began;
    expect(locked).toBeGreaterThan(0);
    holds.push(end - locked);
    if (mode === "stale") {
      expect(end - locked).toBeLessThan(500);
      const progress = await citationProgress(accountId);
      if (turn <= size / 50) {
        // A full page emits 500 citations, then 300 from its remaining
        // 38 letters. The second turn must finish that same page.
        const cursor = JSON.parse(progress!.cursor!);
        expect(cursor.pending?.length ?? 0).toBe(turn % 2 ? 38 : 0);
        expect(cursor.after.id === previous).toBe(turn % 2 === 0);
        previous = cursor.after.id;
      } else {
        expect(progress?.doneAt).toBeTruthy();
      }
    }
    if (turn === 3) {
      const prior = (await citationProgress(accountId))!.cursor;
      expect(prior).toBeTruthy();
      expect(await count()).toBe(1300);
      await owned.close();
      owned = makeOwnedDb(PG_TEST_URL);
      expect((await citationProgress(accountId))!.cursor).toBe(prior);
    }
    if (turn === 4) expect(await count()).toBe(1600);
    if (!more) break;
  }
  const elapsed = performance.now() - start;
  expect((await citationProgress(accountId))?.doneAt).toBeTruthy();
  expect(await count()).toBe(size * 8 + 2);
  await stats();
  holds.sort((a, b) => a - b);
  console.info(
    "CITATION walk",
    JSON.stringify({
      size,
      turns: holds.length,
      walk,
      elapsed,
      rate: (size * 1000) / elapsed,
      p95: holds[Math.ceil(holds.length * 0.95) - 1],
      max: holds.at(-1),
    }),
  );
}

// The dense benchmark uses the same stale tenant boundary as the reference walk.
it("advances through eighty split pairs without deleting sources under the account lock", async () => {
  const mode = process.env.OHMAIL_CITATION_BENCH;
  if (mode !== "dense" && mode !== "dense-large") return splitPages(0);
  await freezeStore(true);
  try {
    await matureStore();
    await splitPages(mode === "dense-large" ? 400000 : 200000);
  } finally {
    await freezeStore(false);
  }
}, 1200000);

async function seedSplits(size: number, inline = false) {
  const s = await split();
  const { db, accountId, mailboxId } = s;
  await finishAnchors(accountId);
  for (let start = 0; start < size; start += 10000) {
    const group = await s.thread(id());
    await db.execute(sql`insert into messages(account_id,mailbox_id,thread_id,message_id_header,body_hash,dedup_key,date)
      select ${accountId},${mailboxId},${group},'older-'||g,md5(g::text),md5(g::text),
        now() - interval '1 day' - g * interval '1 second'
      from generate_series(${start + 1}::int,${start + 10000}::int) g`);
    await db.execute(sql`insert into message_bodies(message_id, account_id, headers)
      select id,account_id,jsonb_build_object('references',jsonb_build_array('<missing-'||id||'>'))
      from messages where account_id=${accountId} and thread_id=${group}`);
  }
  const sources: string[] = [];
  const children: string[] = [];
  const targets: string[] = [];
  const parents: string[] = [];
  for (let i = 0; i < 80; i++) {
    const parent = id(),
      absent = id();
    const target = await s.thread(parent),
      source = await s.thread(absent);
    targets.push(target);
    sources.push(source);
    const child = await s.letter(source, id(), [absent, parent]);
    children.push(child);
    if (inline)
      await db.execute(sql`insert into message_thread_citations(account_id,message_id,cited_id,priority)
      values (${accountId},${child},${parent},0),(${accountId},${child},${absent},1)`);
    const original = await s.letter(target, parent, []);
    parents.push(original);
    await db.execute(sql`update messages set date = now() - ${2 * i} * interval '1 second'
      where account_id=${accountId} and id in (${child},${original})`);
  }
  const left = async () =>
    (
      await db
        .select({ id: threads.id })
        .from(threads)
        .where(and(eq(threads.accountId, accountId), inArray(threads.id, sources)))
    ).length;
  expect(await left()).toBe(80);
  return { s, db, accountId, children, targets, parents, left };
}

async function splitPages(size: number) {
  const { db, accountId, children, targets, left } = await seedSplits(size);
  if (size) {
    // Measure the referencing-side query PostgreSQL issues for a retired row.
    const plan = await db.execute(sql`explain (analyze, buffers, format json)
      select 1 from only messages where thread_id = ${randomUUID()} and account_id = ${accountId} for key share`);
    const detail = (plan[0]!["QUERY PLAN"] as Record<string, unknown>[])[0]!;
    const scan = (detail.Plan as { Plans: Record<string, unknown>[] }).Plans[0]!;
    console.info(
      "SPLIT foreign key",
      JSON.stringify({
        index: scan["Index Name"],
        filtered: scan["Rows Removed by Filter"],
        ms: detail["Execution Time"],
      }),
    );
  }
  const pg = new PgDialect();
  const holds: number[] = [];
  let prior: string | null = null;
  let turns = 0;
  let cleanupMax = 0;
  let worst = { turn: 0, work: 0, commit: 0, longestGap: 0, stage: "" };
  let peak = 0;
  let deletes = 0;
  const started = performance.now();
  for (; turns < size / 100 + 100; turns++) {
    let locked = 0;
    let underLock = false;
    let limited = false;
    let lockMeasured = false;
    // Measure gaps between statement starts separately from the wait for
    // commit. Keep only operation categories, never SQL or parameters.
    let previous = 0,
      longestGap = 0;
    let stage = "",
      previousStage = "";
    const tick = (time: number, next: string) => {
      if (!locked || lockMeasured) return;
      const gap = time - (previous || locked);
      if (gap > longestGap) {
        longestGap = gap;
        stage = previousStage || "lock";
      }
      previous = time;
      previousStage = next;
    };
    const transact = db.transaction.bind(db);
    const transactions = vi.spyOn(db, "transaction").mockImplementation(async (work, config) => {
      const start = performance.now();
      let commitStart = 0;
      const result = await transact(async (tx) => {
        const value = await work(tx);
        commitStart = performance.now();
        tick(commitStart, "commit");
        return value;
      }, config);
      if (locked && !lockMeasured) {
        const end = performance.now();
        holds.push(end - locked);
        if (end - locked > peak) {
          peak = end - locked;
          worst = {
            turn: turns + 1,
            work: commitStart - locked,
            commit: end - commitStart,
            longestGap,
            stage,
          };
          if (peak >= 500) console.info("SPLIT slow turn", JSON.stringify(worst));
        }
        lockMeasured = true;
      } else {
        cleanupMax = Math.max(cleanupMax, performance.now() - start);
      }
      return result;
    });
    const compile = PgDialect.prototype.sqlToQuery;
    const queries = vi.spyOn(PgDialect.prototype, "sqlToQuery").mockImplementation(function (
      this: PgDialect,
      ...args
    ) {
      const q = compile.apply(this, args);
      tick(performance.now(), q.sql.match(/^(select|insert|update|delete)/i)?.[0] ?? "other");
      return q;
    });
    let more;
    try {
      more = await repairThreadAnchors(db as never, accountId, async (tx) => {
        const raw = tx as unknown as { execute(q: import("drizzle-orm").SQL): Promise<unknown> };
        const exec = raw.execute.bind(raw);
        raw.execute = async (q) => {
          const shape = pg.sqlToQuery(q);
          const result = await exec(q);
          if (
            /pg_(?:try_)?advisory_xact_lock/.test(shape.sql) &&
            Number(shape.params[0]) === ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS
          )
            locked = performance.now();
          return result;
        };
        return true;
      });
      for (const r of queries.mock.results) {
        if (r.type !== "return") continue;
        const query = r.value.sql;
        if (query.includes("set local statement_timeout")) {
          limited = true;
          underLock = false;
        }
        if (
          /pg_(?:try_)?advisory_xact_lock/.test(query) &&
          Number(r.value.params[0]) === ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS
        )
          underLock = true;
        if (query.includes('delete from "threads"')) {
          deletes++;
          expect(underLock).toBe(false);
          expect(limited).toBe(true);
        }
        if (/pg_(?:try_)?advisory_xact_lock/.test(query)) limited = false;
      }
    } finally {
      queries.mockRestore();
      transactions.mockRestore();
    }
    const mark = await citationProgress(accountId);
    if (!mark?.doneAt) {
      expect(mark?.cursor !== prior).toBe(true);
      prior = mark!.cursor;
    }
    if (locked) {
      expect(lockMeasured).toBe(true);
      expect(holds.at(-1)).toBeLessThan(500);
    }
    if (!more) break;
  }
  expect((await citationProgress(accountId))?.doneAt).toBeTruthy();
  expect(await left()).toBe(0);
  expect(deletes).toBeGreaterThanOrEqual(80);
  const rows = await db
    .select({ id: messages.id, thread: messages.threadId })
    .from(messages)
    .where(and(eq(messages.accountId, accountId), inArray(messages.id, children)));
  const byId = new Map(rows.map((r) => [r.id, r.thread]));
  expect(children.every((child, i) => byId.get(child) === targets[i])).toBe(true);
  expect(holds.length).toBeGreaterThanOrEqual(2);
  holds.sort((a, b) => a - b);
  console.info(
    "SPLIT walk",
    JSON.stringify({
      size,
      turns: turns + 1,
      elapsed: performance.now() - started,
      cleanupMax,
      worst,
      deletes,
      p95: holds[Math.ceil(holds.length * 0.95) - 1],
      max: holds.at(-1),
    }),
  );
}

it("commits the merge before cleanup and rechecks each retired source on retry", async () => {
  const s = await split();
  await s.db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  const compile = PgDialect.prototype.sqlToQuery;
  const stop = vi.spyOn(PgDialect.prototype, "sqlToQuery").mockImplementation(function (
    this: PgDialect,
    ...args
  ) {
    const query = compile.apply(this, args);
    if (query.sql.includes('delete from "threads"')) throw new Error("cleanup interrupted");
    return query;
  });
  try {
    await expect(s.repair()).rejects.toThrow("cleanup interrupted");
  } finally {
    stop.mockRestore();
  }
  expect((await s.membership()) === s.target).toBe(true);
  const retired = () =>
    s.db
      .select({ root: threads.rootMessageIdHeader })
      .from(threads)
      .where(and(eq(threads.accountId, s.accountId), eq(threads.id, s.source)));
  expect((await retired())[0]?.root === null).toBe(true);
  const pending = () =>
    s.db
      .select({ id: passProgress.subjectId })
      .from(passProgress)
      .where(and(eq(passProgress.accountId, s.accountId), eq(passProgress.job, "thread_cleanup")));
  expect((await pending()).length).toBe(1);
  const added = await s.letter(s.source, id(), []);
  await s.repair();
  expect((await pending()).length).toBe(0);
  expect((await retired()).length).toBe(1);
  expect((await s.membership(added)) === s.source).toBe(true);
});

it("yields retired threads when the fleet has no cleanup slot and drains them on restart", async () => {
  const s = await split();
  await finishAnchors(s.accountId);
  await s.db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  const sourcesLeft = async () =>
    (
      await s.db
        .select({ id: threads.id })
        .from(threads)
        .where(and(eq(threads.accountId, s.accountId), eq(threads.id, s.source)))
    ).length;
  let denied = false;
  let more: boolean | undefined;
  // A busy turn can yield before the merge creates a cleanup request.
  for (let turn = 0; turn < 20 && !denied; turn++) {
    more = await repairThreadAnchors(s.db as never, s.accountId, async (tx) => {
      const [row] = await tx
        .select({ id: passProgress.subjectId })
        .from(passProgress)
        .where(and(eq(passProgress.accountId, s.accountId), eq(passProgress.job, "thread_cleanup")));
      denied = !!row;
      return !denied;
    });
  }
  expect(denied).toBe(true);
  expect(more).toBeFalsy();
  expect((await s.membership()) === s.target).toBe(true);
  expect(await sourcesLeft()).toBe(1);
  await s.repair();
  expect(await sourcesLeft()).toBe(0);
});

it("imports eighty late parents in one transaction without waiting on retired thread deletion", async () => {
  const large = process.env.OHMAIL_CITATION_BENCH === "inline";
  if (large) await freezeStore(true);
  try {
    if (large) await matureStore();
    const size = large ? 400000 : 0;
    const { s, db, accountId, parents, left, children, targets } = await seedSplits(size, true);
    await db
      .insert(passProgress)
      .values({ accountId, subjectId: accountId, job: "thread_citations", doneAt: new Date() });
    let acquired = 0;
    const changes = await db.transaction(async (raw) => {
      const tx = raw as unknown as Tx;
      await lockThreadStructure(tx, accountId);
      acquired = performance.now();
      return probeThreadAnchors(tx, accountId, parents);
    });
    const hold = performance.now() - acquired;
    const pending = async () =>
      (
        await db
          .select({ id: passProgress.subjectId })
          .from(passProgress)
          .where(and(eq(passProgress.accountId, accountId), eq(passProgress.job, "thread_cleanup")))
      ).length;
    console.info("INLINE import", JSON.stringify({ size, hold, queued: await pending() }));
    expect(hold).toBeLessThan(500);
    expect(changes.filter((c) => c.op === "delete")).toHaveLength(80);
    expect(await pending()).toBe(80);
    expect(await left()).toBe(80);
    const moved = await db
      .select({ id: messages.id, thread: messages.threadId })
      .from(messages)
      .where(and(eq(messages.accountId, accountId), inArray(messages.id, children)));
    const membership = new Map(moved.map((row) => [row.id, row.thread]));
    expect(children.every((child, i) => membership.get(child) === targets[i])).toBe(true);
    for (let i = 0; i < 80; i++) {
      const before = await pending();
      const more = await s.repair();
      expect(await pending()).toBeLessThan(before);
      if (!more) break;
    }
    expect(await pending()).toBe(0);
    expect(await left()).toBe(0);
  } finally {
    if (large) await freezeStore(false);
  }
}, 1200000);

async function awaitingCleanup() {
  const s = await split();
  const { db, accountId } = s;
  const retired = await s.thread(id());
  await db.update(threads).set({ rootMessageIdHeader: null }).where(eq(threads.id, retired));
  await finishAnchors(accountId);
  await db.insert(passProgress).values([
    { accountId, subjectId: accountId, job: "thread_citations", doneAt: new Date() },
    { accountId, subjectId: retired, job: "thread_cleanup", requestedAt: new Date() },
  ]);
  const services = accountServices(db, {
    accountId,
    userId: null,
    now: () => new Date(),
    requestId: "retirement",
  });
  return { ...s, retired, services };
}

it("keeps a racing attachment and finishes its cleanup request without a foreign key error", async () => {
  const s = await awaitingCleanup();
  let result: Promise<boolean> | undefined;
  const writer = makeOwnedDb(PG_TEST_URL);
  const attached = await writer.db
    .transaction(async (tx) => {
      const [row] = await tx
        .insert(messages)
        .values({
          accountId: s.accountId,
          mailboxId: s.mailboxId,
          threadId: s.retired,
          messageIdHeader: id(),
          bodyHash: randomUUID(),
          dedupKey: randomUUID(),
        })
        .returning({ id: messages.id });
      result = s.repair().then(
        () => true,
        () => false,
      );
      const until = performance.now() + 1500;
      while (performance.now() < until) {
        await tx.execute(sql`select pg_stat_clear_snapshot()`);
        const [blocked] = await tx.execute(sql`select exists(select 1 from pg_stat_activity
        where datname=current_database() and pg_backend_pid() = any(pg_blocking_pids(pid))) as waiting`);
        if (blocked!.waiting) return row!.id;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error("Cleanup never reached the uncommitted attachment");
    })
    .finally(() => writer.close());
  expect(await result).toBe(true);
  expect((await s.membership(attached)) === s.retired).toBe(true);
  const requests = await s.db
    .select({ id: passProgress.subjectId })
    .from(passProgress)
    .where(and(eq(passProgress.accountId, s.accountId), eq(passProgress.job, "thread_cleanup")));
  expect(requests.length).toBe(0);
});

it("rejects stale writes before physical cleanup without publishing a thread update", async () => {
  const { services, accountId, db, mailboxId, retired, target } = await awaitingCleanup();
  const { ctx, thread: service, drafts: compose, contacts } = services;
  const { draft } = await compose.create(ctx, { mailboxId, threadId: target, subject: "Draft" });
  const missing = { code: "not_found" };
  await expect(service.patch(ctx, retired, { muted: true })).rejects.toMatchObject(missing);
  await expect(service.merge(ctx, { threadIds: [retired, target] })).rejects.toMatchObject(missing);
  await expect(compose.create(ctx, { mailboxId, threadId: retired })).rejects.toMatchObject(missing);
  await expect(compose.update(ctx, draft.id, { threadId: retired })).rejects.toMatchObject(missing);
  await expect(contacts.addThreadNote(ctx, retired, "Note")).rejects.toMatchObject(missing);
  const [events] = await db.execute(
    sql`select count(*) as n from change_log where account_id=${accountId} and entity_type='thread' and entity_id=${retired}`,
  );
  expect(Number(events!.n)).toBe(0);
  const [unchanged] = await db
    .select({ thread: drafts.threadId })
    .from(drafts)
    .where(eq(drafts.id, draft.id));
  expect(unchanged?.thread === target).toBe(true);
});

it("retires explicit merge sources until cleanup runs even after both walks finish", async () => {
  const s = await split();
  await finishAnchors(s.accountId);
  await s.db
    .insert(passProgress)
    .values({ accountId: s.accountId, subjectId: s.accountId, job: "thread_citations", doneAt: new Date() });
  const { ctx, thread: api } = accountServices(s.db, {
    accountId: s.accountId,
    userId: null,
    now: () => new Date(),
    requestId: "merge",
  });
  await api.merge(ctx, { threadIds: [s.target, s.source] });
  const source = async () =>
    (await s.db.select({ id: threads.id }).from(threads).where(eq(threads.id, s.source))).length;
  expect(await source()).toBe(1);
  expect((await s.membership()) === s.target).toBe(true);
  await expect(api.get(ctx, s.source)).rejects.toMatchObject({ code: "not_found" });
  await expect(api.merge(ctx, { threadIds: [s.target, s.source] })).rejects.toMatchObject({
    code: "not_found",
  });
  await s.repair();
  expect(await source()).toBe(0);
});

it("yields a busy structure lock with the same anchor still owed", async () => {
  const s = await split();
  await s.db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  await s.db.transaction(async (tx) => {
    await lockThreadStructure(tx as never, s.accountId);
    expect(await s.repair()).toBeUndefined();
    expect(await s.membership()).toBe(s.source);
  });
  await s.repair();
  expect(await s.membership()).toBe(s.target);
});

it("identifies the cancelled anchor probe and retries its exact cursor", async () => {
  const s = await split();
  await s.db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  const cursor = JSON.stringify({ root: "" });
  await s.db.insert(passProgress).values({
    accountId: s.accountId, subjectId: s.accountId, job: "thread_anchors", cursor,
  });
  const compile = PgDialect.prototype.sqlToQuery;
  const cancel = vi.spyOn(PgDialect.prototype, "sqlToQuery").mockImplementation(function (this: PgDialect, ...args) {
    const query = compile.apply(this, args);
    if (query.sql.includes("as \"citing_thread\"")) throw Object.assign(new Error("cancelled"), { code: "57014" });
    return query;
  });
  let step: string | undefined;
  try {
    await expect(repairThreadAnchors(s.db as never, s.accountId, undefined, undefined, (next) => {
      step = next;
    })).rejects.toThrow("cancelled");
  } finally {
    cancel.mockRestore();
  }
  expect(step).toBe("reverse");
  const [mark] = await s.db.select().from(passProgress).where(eq(passProgress.accountId, s.accountId));
  expect(mark!.cursor).toBe(cursor);
  expect(await s.membership()).toBe(s.source);
  await s.repair();
  expect(await s.membership()).toBe(s.target);
});

it("can find closed placements and drafts by their admitted or attached thread", async () => {
  await ensureMaintenanceIndexes(owned.db as never);
  await owned.db.transaction(async (tx) => {
    await tx.execute(sql`set local enable_seqscan = off`);
    const account = randomUUID();
    const thread = randomUUID();
    for (const [table, column] of [
      [folderState, folderState.admissionThreadId],
      [drafts, drafts.threadId],
    ] as const) {
      const plan = await tx.execute(sql`explain (format json) select 1 from ${table}
        where ${table.accountId} = ${account} and ${column} = ${thread}`);
      const nodes = JSON.stringify(plan);
      expect(nodes).toMatch(new RegExp('"Index Cond":"[^"]*' + column.name + " = "));
    }
  });
});

it("commits one page per worker turn and drains cleanup before finishing", async () => {
  const s = await split();
  await s.db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  let turns = 0;
  let more;
  do {
    let slots = 0;
    more = await repairThreadAnchors(
      s.db as never, s.accountId, async () => { slots++; return true; }, undefined, undefined, "slice",
    );
    expect(slots).toBe(1);
    turns++;
  } while (more && turns < 10);
  expect(more).toBe(false);
  expect(turns).toBe(3);
  expect(await s.membership()).toBe(s.target);
  const [retired] = await s.db.select().from(threads).where(eq(threads.id, s.source));
  expect(retired).toBeUndefined();
});

it("uses a generic plan only for the cleanup transaction", async () => {
  const s = await split();
  await s.db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  const compile = PgDialect.prototype.sqlToQuery;
  const observe = vi.spyOn(PgDialect.prototype, "sqlToQuery").mockImplementation(function (this: PgDialect, ...args) {
    const query = compile.apply(this, args);
    // Make deletion succeed only with the setting the foreign key check inherits.
    if (query.sql.startsWith('delete from "threads"'))
      query.sql += " and current_setting('plan_cache_mode') = 'force_generic_plan'";
    return query;
  });
  try {
    const modes: unknown[] = [];
    await repairThreadAnchors(s.db as never, s.accountId, async (tx) => {
      const [row] = await tx.execute(sql`select current_setting('plan_cache_mode') as mode`);
      modes.push(row!.mode);
      return true;
    });
    expect(modes).toHaveLength(3);
    expect(modes).not.toContain("force_generic_plan");
    expect(await s.membership()).toBe(s.target);
    const [source] = await s.db.select().from(threads).where(eq(threads.id, s.source));
    expect(source).toBeUndefined();
  } finally {
    observe.mockRestore();
  }
});

it("advances anchors after every attempt to delete the first retired source times out", async () => {
  const s = await awaitingCleanup();
  const { db, accountId } = s;
  const turn = () => repairThreadAnchors(db as never, accountId, undefined, undefined, undefined, "slice");
  const compile = PgDialect.prototype.sqlToQuery;
  const slow = vi.spyOn(PgDialect.prototype, "sqlToQuery").mockImplementation(function (
    this: PgDialect,
    ...args
  ) {
    const query = compile.apply(this, args);
    if (query.sql.startsWith('delete from "threads"')) query.sql += " returning (select pg_sleep(3))";
    return query;
  });
  try {
    await expect(turn()).rejects.toMatchObject({ code: "57014" });
    await db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
    await db.update(passProgress).set({ doneAt: null })
      .where(and(eq(passProgress.accountId, accountId), eq(passProgress.job, "thread_anchors")));
    expect(await turn()).toBe(true);
    expect(await s.membership()).toBe(s.target);
    await expect(turn()).rejects.toMatchObject({ code: "57014" });
    expect(await s.membership()).toBe(s.target);
    const pending = await db.select().from(passProgress)
      .where(and(eq(passProgress.accountId, accountId), eq(passProgress.subjectId, s.retired)));
    expect(pending).toHaveLength(1);
  } finally {
    slow.mockRestore();
  }
}, 15000);

it("reaches the same threads after busy locks and a cancelled cursor write", async () => {
  const { s, db, accountId, left } = await seedSplits(0);
  await db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  await db.delete(passProgress).where(eq(passProgress.accountId, accountId));
  const retired = await s.thread(id());
  await db.update(threads).set({ rootMessageIdHeader: null }).where(eq(threads.id, retired));
  await db.insert(passProgress).values({
    accountId, subjectId: retired, job: "thread_cleanup", requestedAt: new Date(),
  });
  await db.execute(sql`with added as (
    insert into threads (account_id, root_message_id_header, subject)
    select ${accountId}, 'history-' || n, 'History' from generate_series(1,400) n
    returning id, root_message_id_header
  ) insert into messages (account_id, mailbox_id, thread_id, message_id_header, body_hash, dedup_key)
    select ${accountId}, ${s.mailboxId}, id, root_message_id_header, id::text, id::text from added`);
  const snapshot = async (handle: Tx) => ({
    members: await handle.select({ id: messages.id, thread: messages.threadId }).from(messages)
      .where(eq(messages.accountId, accountId)).orderBy(messages.id),
    roots: await handle.select({ id: threads.id, header: threads.rootMessageIdHeader }).from(threads)
      .where(eq(threads.accountId, accountId)).orderBy(threads.id),
  });
  const walk = async (handle: Tx, interrupt: boolean) => {
    const page = () => repairThreadAnchors(handle, accountId, undefined, undefined, undefined, "slice");
    for (let turn = 0; turn < 100; turn++) {
      if (interrupt && (turn === 0 || turn === 2)) {
        await db.transaction(async (other) => {
          if (turn === 0) await lockThreadStructure(other as never, accountId);
          else await lockAccountRuleKeys(other as never, accountId);
          expect(await page()).toBeUndefined();
        });
      }
      if (interrupt && turn === 2) {
        const compile = PgDialect.prototype.sqlToQuery;
        const slow = vi.spyOn(PgDialect.prototype, "sqlToQuery").mockImplementation(function (
          this: PgDialect,
          ...args
        ) {
          const query = compile.apply(this, args);
          if (query.sql.startsWith('insert into "pass_progress"') && query.sql.includes("returning"))
            query.sql += ", (select pg_sleep(3))";
          return query;
        });
        try {
          await expect(page()).rejects.toMatchObject({ code: "57014" });
        } finally {
          slow.mockRestore();
        }
      }
      const more = turn % 2 === 0 ? await page()
        : await repairThreadAnchors(handle, accountId, undefined, undefined, undefined, "cleanup");
      expect(more).toBeDefined();
      if (!more) {
        expect(turn).toBeGreaterThan(2);
        return snapshot(handle);
      }
    }
    throw new Error("repair did not finish");
  };

  // Roll the reference walk back so both walks start with the very same row ids.
  const reset = new Error("restore initial threads");
  let expected: Awaited<ReturnType<typeof snapshot>> | undefined;
  await expect(db.transaction(async (tx) => {
    expected = await walk(tx as never, false);
    throw reset;
  })).rejects.toBe(reset);
  expect(await walk(db as never, true)).toEqual(expected);
  expect(await left()).toBe(0);
  expect(await s.membership()).toBe(s.target);
}, 30000);

it("agrees with the full hub guard at every citation seek on the server", async () => {
  const { checkCitationWindow } = await import("./_thread-citation-window.js");
  await checkCitationWindow(owned.db);
});

it("reads the recent headers from a slow disk without outlasting the statement limit", async () => {
  const s = await split();
  const { db, accountId } = s;
  await db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  const filler = await s.thread(id());
  await db.execute(sql`with recent as (
    insert into messages(account_id, mailbox_id, thread_id, date, body_hash, dedup_key)
    select ${accountId}, ${s.mailboxId}, ${filler}, now(), g::text, g::text from generate_series(1,2000) g
    returning account_id, id
  ) insert into message_bodies(account_id, message_id, headers) select account_id, id, '{}' from recent`);
  await db.insert(passProgress).values(
    { accountId, subjectId: accountId, job: "thread_anchors", cursor: JSON.stringify({ pending: [s.middle], scanned: true }) },
  );
  const steps: string[] = [];
  await db.transaction(async tx => {
    await tx.execute(sql`create temporary view message_bodies as
      select account_id, message_id, case when pg_sleep(0.0015)::text = '' then b.headers end as headers from public.message_bodies b`);
    await repairThreadAnchors(tx, accountId, undefined, undefined, step => steps.push(step), "slice");
    await tx.execute(sql`drop view pg_temp.message_bodies`);
  });
  expect(steps).toContain("hubSample");
  expect(steps).toContain("verdictPage");
  for (let i = 0; i < 60; i++) if (!(await s.repair())) break;
  expect(await s.membership()).toBe(s.target);
}, 60000);

it("resolves a pending anchor without rereading the passed window and finishes both walks", async () => {
  const s = await split();
  const { db, accountId } = s;
  await db.update(messages).set({ threadId: s.target }).where(eq(messages.id, s.middle));
  const filler = await s.thread(id());
  await db.execute(sql`with recent as (
    insert into messages(account_id, mailbox_id, thread_id, date, body_hash, dedup_key, created_at, updated_at)
    select ${accountId}, ${s.mailboxId}, ${filler}, now(), g::text, g::text, now() - interval '1 day', now() - interval '1 day'
    from generate_series(1,2000) g
    returning account_id, id
  ) insert into message_bodies(account_id, message_id, headers) select account_id, id, '{}' from recent`);
  const [after] = await db.execute(sql`select id, date::text from messages where account_id = ${accountId}
    order by date desc nulls last, id desc offset 1999 limit 1`);
  await db.insert(passProgress).values([
    { accountId, subjectId: accountId, job: "thread_anchors", cursor: JSON.stringify({ pending: [s.middle], scanned: true }) },
    { accountId, subjectId: accountId, job: "thread_citations", startedAt: new Date(), cursor: JSON.stringify({ after }) },
  ]);
  const steps: string[] = [];
  await db.transaction(async tx => {
    // Only the older reply can be read. Opening a filler header fails its JSON cast.
    await tx.execute(sql`create temporary view message_bodies as
      select account_id, message_id, case when headers = '{}'::jsonb then message_id::text::jsonb else headers end as headers
      from public.message_bodies`);
    await repairThreadAnchors(tx, accountId, undefined, undefined, step => steps.push(step), "slice");
    await tx.execute(sql`drop view pg_temp.message_bodies`);
  });
  expect(steps).toContain("verdictPage");
  expect(await s.membership()).toBe(s.target);
  for (let i = 0; i < 10; i++) if (!(await s.repair())) break;
  for (const job of ["thread_anchors", "thread_citations"]) {
    const [mark] = await db.select().from(passProgress)
      .where(and(eq(passProgress.accountId, accountId), eq(passProgress.job, job)));
    expect(mark?.doneAt).toBeInstanceOf(Date);
  }
});
