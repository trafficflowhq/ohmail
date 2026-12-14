import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  accounts,
  auditLog,
  bindDb,
  drafts,
  folderState,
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
  const child = await letter(source, id(), [parent]);
  const middle = await letter(null, parent, [root], id());
  const repo = new DrizzleRepo(db as never);
  const arrive = (locked = true) =>
    repo.transaction(async (tx) => {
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
    for (let i = 0; i < 20; i++) await s.letter(await s.thread(id()), id(), [s.parent]);
  } else if (reason === "domains") {
    await s.letter(s.source, id(), [s.parent], randomUUID() + "@" + "other.invalid");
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
