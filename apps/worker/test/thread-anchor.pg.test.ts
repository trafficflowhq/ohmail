import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { and, eq, sql } from "drizzle-orm";
import {
  accounts,
  auditLog,
  bindDb,
  drafts,
  folderState,
  lockThreadStructure,
  mailboxes,
  messageBodies,
  messages,
  passProgress,
  rules,
  threadNotes,
  threads,
  type Tx,
} from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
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
      (r) => r.type === "return" && r.value.sql.includes("strpos(") && r.value.sql.includes("date"),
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
