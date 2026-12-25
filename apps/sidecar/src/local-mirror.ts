/**
 * Taking a removed mailbox's mail off this machine — the standalone door's half of "start empty".
 * Not in `MailboxService.delete`, which is the HOSTED door's too, where the row and the mirror are
 * separate (deleting mail rows would delete the wrong copy); on the standalone door the local
 * database is BOTH server and mirror, so a removal that leaves the mail removed nothing a person can
 * see. Measured without it: the credential went, the mail stayed, and re-connecting the address
 * inserted a SECOND row, after which the feed served both rows' copies of every message. Children
 * first (nothing cascades); `local-mirror-census.test.ts` derives the tables from the schema. Left:
 * the tombstone and the account's own rows; a thread goes once no other mailbox is in it. And on
 * this door the UNSENT DRAFTS, with their sends: their words are on no server.
 */

import { and, asc, eq, exists, gt, inArray, isNotNull, isNull, ne, notExists, or, sql, type SQL } from "drizzle-orm";
import { dialect } from "@trafficflow/db/dialect";
import {
  approvals, attachments, auditLog, awayReplies, screenerLearning,
  draftFileEnded, draftFiles, drafts, flagState, folderOps, folderState, junkRescues, mailboxCredentials, mailboxes, mailboxFolders, passProgress,
  mailboxProfileMirror, messageBodies, messageSearch, messageFailures, messageInstances, messageInvitations, messageStates, needsActionLetters,
  messageThreadCitations, messageTags, messages, organizerRequests, outboundSendFingerprints, outboundSentCopies, outboundSends,
  orphanedSettingsHashRows, recordChanges, recordMailboxRemoved, routingDecisions, scheduledSendFiles, settingsHashRows,
  threadNotes, threads,
  trackerEvents,
  unsubscribeExamined, unsubscribeRecords,
  type LedgerTx, type Tx,
} from "@trafficflow/db";

import type { LocalDb } from "./db.js";

/**
 * Every table this wipe empties, in the order it empties them, named as the schema names them.
 *
 * Exported for the census test alone — the wipe itself uses the drizzle objects below, because a
 * string list that drove the deletes would be a second spelling of the schema and would not
 * typecheck against it. This is the list a reader checks, and the test checks it against the FK
 * graph rather than against a copy of itself. `drafts` and the two send tables are emptied whole
 * only on the Cloud door; the standalone removal takes their `sent` rows and keeps the rest.
 */
export const WIPED_TABLES: readonly string[] = [
  "scheduled_send_files",
  "draft_files",
  "outbound_sent_copies",
  "outbound_send_fingerprints",
  "outbound_sends",
  "drafts",
  "message_thread_citations",
  "message_tags",
  "away_replies",
  "screener_learning",
  "unsubscribe_examined",
  "unsubscribe_records",
  "attachments",
  "tracker_events",
  "message_states",
  "message_invitations",
  "needs_action_letters",
  "approvals",
  "routing_decisions",
  "message_bodies",
  "message_search",
  "flag_state",
  "folder_state",
  "message_instances",
  "message_failures",
  "folder_ops",
  "junk_rescues",
  "pass_progress",
  "mailbox_folders",
  "mailbox_profile_mirror",
  "organizer_requests",
  "mailbox_credentials",
  "thread_notes",
  "threads",
  "messages",
];

/** How many exclusive threads one statement names — bounded, like every id list here. */
const THREAD_PAGE = 500;

/** How many kept drafts one `recordChanges` call announces — under PGlite's bind cap. */
const DRAFT_PAGE = 1000;

/**
 * Delete everything this install mirrored for one mailbox except its unsent drafts, and SAY SO in
 * the change log so the window's own mirror drops it too. Idempotent; safe on an empty store.
 *
 * NOT a transaction, and that is a decision. The caller has already committed the tombstone and
 * the credential deletion, so a failure part-way here — or a close that shuts the store under it —
 * leaves a REMOVED mailbox with some mail still on disk: recoverable by removing again, and
 * finished by the next start, which wipes every tombstone that still holds rows
 * ({@link mirrorRowsRemain}). Wrapping it would put a long multi-table delete inside the same lock
 * as a lifecycle write, on a database also serving the window, for no correctness this needs.
 */
export async function wipeLocalMirror(
  db: LocalDb, args: { accountId: string; mailboxId: string },
): Promise<void> {
  const { accountId, mailboxId } = args;
  /* The conversations the walk is about to take are announced FIRST, in their own transaction: a
     removal retried after a crash re-reads them while they still exist, where a list taken after
     the walk would be empty. */
  await db.transaction(async (tx) => {
    await announceExclusiveThreads(tx as unknown as LedgerTx, accountId, mailboxId);
  });
  /* Sibling drafts whose reply, forward or thread link the walk clears, read while they stand. */
  const unlinked = await draftsLinkedInto(db, mailboxId);
  await deleteMailboxRows(db, mailboxId, { unsentDrafts: "keep" });

  /* ── THE RECEIPT, AND IT IS PART OF THE WIPE RATHER THAN BESIDE IT ──
   * On this door the local database is BOTH server and mirror — but the WINDOW is not this
   * database: it runs its own mirror and learns what exists only from the change log it drains, so
   * the deletes above take the mail off disk and change nothing on screen until one row says it
   * (`recordMailboxRemoved`), from which the client cascades its dependents. INSIDE this function
   * so no caller can take the mail without saying so, and AFTER the deletes so the receipt is only
   * ever true. Its own transaction, because `recordChanges` allocates the account's next seq under
   * the counter's row lock and refuses an autocommit handle, and a transaction is what makes the
   * wake fire at COMMIT rather than for a row that rolled back.
   */
  /* ── AND THE DRAFTS IT KEPT, ANNOUNCED AFTER IT ──
   * Unsent words are on no server, so the walk leaves them. The window's cascade
   * takes every draft naming the mailbox at or below the receipt's seq, so each kept draft, and
   * each sibling whose link the walk cleared, is re-sent as a `draft` update in the same
   * transaction, after the receipt. */
  await db.transaction(async (tx) => {
    await recordMailboxRemoved(tx as unknown as LedgerTx, accountId, mailboxId);
    const kept = (await (tx as unknown as Tx).select({ id: drafts.id }).from(drafts)
      .where(eq(drafts.mailboxId, mailboxId))).map((r) => r.id);
    const ids = [...new Set([...kept, ...unlinked])];
    for (let i = 0; i < ids.length; i += DRAFT_PAGE) {
      await recordChanges(tx as unknown as LedgerTx, ids.slice(i, i + DRAFT_PAGE).map((id) => ({
        accountId, entityType: "draft" as const, entityId: id, op: "update" as const, meta: null,
      })));
    }
  });
}

/** Drafts of OTHER mailboxes replying to, forwarding, or in an exclusive thread of this one. */
async function draftsLinkedInto(db: Tx, mailboxId: string): Promise<string[]> {
  const ownMessages = db.select({ id: messages.id }).from(messages)
    .where(eq(messages.mailboxId, mailboxId));
  const ownThreads = db.select({ id: threads.id }).from(threads).where(onlyThisMailbox(db, mailboxId));
  const rows = await db.select({ id: drafts.id }).from(drafts).where(and(
    ne(drafts.mailboxId, mailboxId),
    or(
      and(isNotNull(drafts.inReplyToMessageId), inArray(drafts.inReplyToMessageId, ownMessages)),
      and(isNotNull(drafts.forwardOfMessageId), inArray(drafts.forwardOfMessageId, ownMessages)),
      and(isNotNull(drafts.threadId), inArray(drafts.threadId, ownThreads)),
    ),
  ));
  return rows.map((r) => r.id);
}

/**
 * The TABLE WALK alone, with no receipt and no transaction of its own — {@link wipeLocalMirror}'s
 * body, named so the Cloud door can run the same deletes inside ITS page transaction when the
 * hosted feed says a mailbox was erased. One spelling of "what a mailbox's mail is", because two
 * would drift the moment a table is added; `local-mirror-census.test.ts` reads {@link WIPED_TABLES}
 * against the FK graph and so covers both callers. Takes the generic query runner rather than
 * {@link LocalDb}: the standalone door hands the top-level handle, the Cloud door the page's
 * transaction handle, and the statements are identical. `unsentDrafts` is the one difference, and
 * required so no caller picks it by default: `"keep"` on the standalone removal, `"delete"` where
 * the hosted erasure already took the drafts.
 */
export async function deleteMailboxRows(
  db: Tx, mailboxId: string, opts: { unsentDrafts: "keep" | "delete" },
): Promise<void> {
  /** The mailbox's own messages, as a subquery — never a list of ids read into memory. */
  const ownMessages = db.select({ id: messages.id }).from(messages)
    .where(eq(messages.mailboxId, mailboxId));

  // ── DRAFTS FIRST, AND WHAT THEY POINT AT ──────────────────────────────────────────────────
  /* `delete` (the Cloud door: the hosted erasure took them) takes every draft. `keep` (the
     standalone removal) takes only `sent` drafts, whose words are in the server's
     Sent folder: an unsent draft is on no server, so it stays with its sends and their claims. */
  const goneDrafts = db.select({ id: drafts.id }).from(drafts).where(
    opts.unsentDrafts === "delete"
      ? eq(drafts.mailboxId, mailboxId)
      : and(eq(drafts.mailboxId, mailboxId), eq(drafts.status, "sent")),
  );
  /* A send whose draft is already gone is reached only through this mailbox's content claim;
     the claims go with it (they cascade from the send, and are deleted by key for a store that
     does not enforce the cascade). */
  const claimed = db.select({ id: outboundSendFingerprints.sendId }).from(outboundSendFingerprints)
    .where(eq(outboundSendFingerprints.mailboxId, mailboxId));
  // The Sent copies this mailbox still owes: a removed mailbox has no Sent folder left to file them in.
  await db.delete(outboundSentCopies).where(eq(outboundSentCopies.mailboxId, mailboxId));
  // A scheduled letter's files: a removed mailbox sends nothing, and a kept draft keeps its count as the mark.
  await db.delete(scheduledSendFiles).where(eq(scheduledSendFiles.mailboxId, mailboxId));
  /* The files of the drafts that go; a kept draft keeps them, as it keeps its words. On the Cloud door these rows only name what
     the server holds. On this computer's own store a row knows where its bytes lie: it is ended, and the clean-up takes both. */
  const now = new Date();
  if (opts.unsentDrafts === "keep") {
    await db.update(draftFiles).set(draftFileEnded(now)).where(and(inArray(draftFiles.draftId, goneDrafts), isNotNull(draftFiles.dekEnc)));
    // One that waits for the Undo of a discarded draft names no mailbox any more: every one of the account ends too.
    await db.update(draftFiles).set(draftFileEnded(now)).where(and(
      inArray(draftFiles.accountId, db.select({ id: mailboxes.accountId }).from(mailboxes).where(eq(mailboxes.id, mailboxId))),
      isNotNull(draftFiles.dekEnc),
      notExists(db.select({ id: drafts.id }).from(drafts).where(eq(drafts.id, draftFiles.draftId))),
    ));
  }
  await db.delete(draftFiles).where(and(
    inArray(draftFiles.draftId, goneDrafts),
    opts.unsentDrafts === "keep" ? and(isNull(draftFiles.dekEnc), gt(draftFiles.expiresAt, now)) : undefined,
  ));
  if (opts.unsentDrafts === "delete") {
    await db.delete(outboundSends).where(inArray(outboundSends.id, claimed));
    await db.delete(outboundSendFingerprints).where(eq(outboundSendFingerprints.mailboxId, mailboxId));
  } else {
    await db.delete(outboundSends).where(and(
      inArray(outboundSends.id, claimed),
      or(isNull(outboundSends.draftId), inArray(outboundSends.draftId, goneDrafts)),
    ));
    await db.delete(outboundSendFingerprints).where(and(
      eq(outboundSendFingerprints.mailboxId, mailboxId),
      notExists(db.select({ one: sql`1` }).from(outboundSends)
        .where(eq(outboundSends.id, outboundSendFingerprints.sendId))),
    ));
  }
  await db.delete(outboundSends).where(inArray(outboundSends.draftId, goneDrafts));
  await db.update(outboundSends).set({ sentBcc: null })
    .where(sql`${outboundSends.sentBcc}->>'mailboxId' = ${mailboxId}`);
  await db.delete(drafts).where(opts.unsentDrafts === "delete"
    ? eq(drafts.mailboxId, mailboxId)
    : and(eq(drafts.mailboxId, mailboxId), eq(drafts.status, "sent")));
  /* A draft in ANOTHER mailbox replying to a message in THIS one. Nullable, so the reply loses its
     thread rather than the draft being destroyed — a person's unsent words are not this
     removal's to take. This was written as "unreachable on a one-mailbox install and cheap", true
     of an install that held one mailbox and reached only after a remove-and-re-add put two rows
     beside each other. An install holds several mailboxes now, so it is an ORDINARY arm: a reply
     drafted in one mailbox to a message in another is a thing people do, and removing the second
     mailbox must take the message without taking the unsent words. */
  await db.update(drafts)
    .set({ inReplyToMessageId: null })
    .where(and(isNotNull(drafts.inReplyToMessageId), inArray(drafts.inReplyToMessageId, ownMessages)));
  // …and a forward drafted there of a message here: the note stays, the original goes.
  await db.update(drafts)
    .set({ forwardOfMessageId: null, forwardParts: null })
    .where(and(isNotNull(drafts.forwardOfMessageId), inArray(drafts.forwardOfMessageId, ownMessages)));

  // ── THE MESSAGES' OWN CHILDREN ────────────────────────────────────────────────────────────
  await db.delete(messageThreadCitations).where(inArray(messageThreadCitations.messageId, ownMessages));
  await db.delete(messageTags).where(inArray(messageTags.messageId, ownMessages));
  /* THE AWAY LEDGER, before the messages it names. It carries a CORRESPONDENT's address, held
     because this mailbox answered them, so a removed mailbox's ledger leaves with it — the
     server's erasure does exactly this and in this order (`mailbox-erasure.ts`). A REMOVAL is not
     an expunge: the whole mailbox goes, so there is no correspondent left to un-answer. Without
     it the wipe threw on `away_replies_message_id_account_fk` before the receipt was written, and
     the mailbox could not be removed at all once the responder had replied to anybody.
     `away_replies` is keyed on the mailbox as well as the message. */
  await db.delete(awayReplies).where(eq(awayReplies.mailboxId, mailboxId));
  await db.delete(screenerLearning).where(eq(screenerLearning.mailboxId, mailboxId));
  // The per-message marks hang off the record by foreign key, so they go first.
  await db.delete(unsubscribeExamined).where(inArray(unsubscribeExamined.messageId, ownMessages));
  await db.delete(unsubscribeRecords).where(eq(unsubscribeRecords.mailboxId, mailboxId));
  await db.delete(attachments).where(inArray(attachments.messageId, ownMessages));
  await db.delete(trackerEvents).where(inArray(trackerEvents.messageId, ownMessages));
  await db.delete(messageStates).where(inArray(messageStates.messageId, ownMessages));
  /* The invitations' identities (mail 0204): by the mailbox, which the row names itself. */
  await db.delete(messageInvitations).where(eq(messageInvitations.mailboxId, mailboxId));
  // The Needs action answers (mail 0249) reference the messages and carry the check's reason.
  await db.delete(needsActionLetters).where(inArray(needsActionLetters.messageId, ownMessages));
  /* `approvals` before `routing_decisions`, the server's order: it references both, and mail 0118
     keys it to the messages too — the Cloud door writes these rows, so without this the same page
     transaction that removes a mailbox throws on `approvals_message_id_account_fk`. */
  await db.delete(approvals).where(inArray(approvals.messageId, ownMessages));
  await db.delete(routingDecisions).where(inArray(routingDecisions.messageId, ownMessages));
  await db.delete(messageBodies).where(inArray(messageBodies.messageId, ownMessages));
  // The search documents (mail 0125) reference the messages and carry the body's words.
  await db.delete(messageSearch).where(inArray(messageSearch.messageId, ownMessages));
  await db.delete(flagState).where(inArray(flagState.messageId, ownMessages));
  await db.delete(folderState).where(inArray(folderState.messageId, ownMessages));

  // ── AND THE MAILBOX'S OWN ─────────────────────────────────────────────────────────────────
  await db.delete(messageInstances).where(eq(messageInstances.mailboxId, mailboxId));
  await db.delete(messageFailures).where(eq(messageFailures.mailboxId, mailboxId));
  /* `folder_ops` before `mailbox_folders`: it references both, and the folder row is the parent. */
  await db.delete(folderOps).where(eq(folderOps.mailboxId, mailboxId));
  /* The queued junk rescues too: they name this mailbox's Junk folder and coordinates in it, and
     they hang off no message row — Junk never enters the mirror. */
  await db.delete(junkRescues).where(eq(junkRescues.mailboxId, mailboxId));
  /* Where this mailbox's one-time passes stood (mail 0203): the rows whose subject it is. The
     account's own passes and another mailbox's are other rows. */
  await db.delete(passProgress).where(eq(passProgress.subjectId, mailboxId));
  await db.delete(mailboxFolders).where(eq(mailboxFolders.mailboxId, mailboxId));
  /* The reader's cached profile and its queued requests carry correspondents' addresses and the
     person's own rules; the credential is already gone on the standalone door (one writer), and
     this is its second reader on the Cloud door, for rows left from a standalone era. */
  await db.delete(mailboxProfileMirror).where(eq(mailboxProfileMirror.mailboxId, mailboxId));
  await db.delete(organizerRequests).where(eq(organizerRequests.mailboxId, mailboxId));
  await stripSettingsHashes(db, mailboxId);
  await db.delete(mailboxCredentials).where(eq(mailboxCredentials.mailboxId, mailboxId));
  await deleteExclusiveThreads(db, mailboxId);
  await db.delete(messages).where(eq(messages.mailboxId, mailboxId));
}

/**
 * The hashes naming a mailbox's settings or its signature come off its audit rows, which stay — the
 * server's erasure does the same (`settingsHashRows`). With no mailbox named: every row naming a
 * mailbox this store has no row for. Returns how many rows it wrote; a clean store writes nothing.
 */
export async function stripSettingsHashes(db: Tx, mailboxId: string | null): Promise<number> {
  const rows = mailboxId === null ? await orphanedSettingsHashRows(db) : await settingsHashRows(db, { mailboxId });
  for (const r of rows) await db.update(auditLog).set({ payload: r.payload }).where(eq(auditLog.id, r.id));
  return rows.length;
}

/**
 * The threads only this mailbox's messages are in — a thread carries the subject and the
 * participants, its notes what the person wrote. The hosted sweep's rule
 * (`mailbox-erasure.ts#eraseExclusiveThreads`): a thread another mailbox is in stays, and a
 * sibling's draft keeps its text and loses the thread. Paged; unhooking this mailbox's messages
 * takes a thread out of the next page, and the delete ends it.
 */
async function deleteExclusiveThreads(db: Tx, mailboxId: string): Promise<void> {
  for (;;) {
    const page = (await db.select({ id: threads.id }).from(threads)
      .where(onlyThisMailbox(db, mailboxId))
      .limit(THREAD_PAGE)).map((r) => r.id);
    if (page.length === 0) return;
    await db.delete(threadNotes).where(inArray(threadNotes.threadId, page));
    await db.update(drafts).set({ threadId: null }).where(inArray(drafts.threadId, page));
    await db.update(messages).set({ threadId: null })
      .where(and(eq(messages.mailboxId, mailboxId), inArray(messages.threadId, page)));
    await db.delete(threads).where(inArray(threads.id, page));
  }
}

/** A thread this mailbox's messages are in and no other mailbox's are — one spelling for both readers. */
function onlyThisMailbox(db: Tx, mailboxId: string): SQL | undefined {
  const inThread = (mine: boolean) => db.select({ one: sql`1` }).from(messages).where(and(
    eq(messages.threadId, threads.id),
    mine ? eq(messages.mailboxId, mailboxId) : ne(messages.mailboxId, mailboxId),
  ));
  return and(exists(inThread(true)), notExists(inThread(false)));
}

/**
 * One `thread` delete on the change log for every conversation {@link deleteExclusiveThreads}
 * will take, so a mirror drops its subject and participants (a mailbox receipt names no thread).
 * Written before the walk, in the caller's transaction; ordered pages, since nothing is deleted
 * here. Returns how many were announced.
 */
export async function announceExclusiveThreads(
  tx: LedgerTx, accountId: string, mailboxId: string,
): Promise<number> {
  const db = tx as unknown as Tx;
  let announced = 0;
  for (;;) {
    const page = (await db.select({ id: threads.id }).from(threads)
      .where(onlyThisMailbox(db, mailboxId))
      .orderBy(asc(threads.id)).limit(THREAD_PAGE).offset(announced)).map((r) => r.id);
    if (page.length === 0) return announced;
    await recordChanges(tx, page.map((id) => ({
      accountId, entityType: "thread" as const, entityId: id, op: "delete" as const, meta: null,
    })));
    announced += page.length;
  }
}

/**
 * DOES THIS INSTALL STILL HOLD ANYTHING OF A MAILBOX THE WIPE TAKES — a message, a folder or a
 * SENT draft. The start asks it of every removed mailbox, to finish a wipe a close or a crash cut
 * short: the walk deletes the sent drafts first, the folders after the messages' children and the
 * messages last, so a wipe cut anywhere leaves one of the three (a mailbox that ever synced has its
 * folders). An unsent draft is not one: the wipe keeps it, and counting it would re-wipe at every
 * start. Three `limit(1)` reads, the first two on an index that leads with the mailbox; asked at
 * every start, so it stays that cheap.
 */
export async function mirrorRowsRemain(db: LocalDb, mailboxId: string): Promise<boolean> {
  const message = await db.select({ id: messages.id }).from(messages)
    .where(eq(messages.mailboxId, mailboxId)).limit(1);
  if (message.length > 0) return true;
  const folder = await db.select({ id: mailboxFolders.id }).from(mailboxFolders)
    .where(eq(mailboxFolders.mailboxId, mailboxId)).limit(1);
  if (folder.length > 0) return true;
  const draft = await db.select({ id: drafts.id }).from(drafts)
    .where(and(eq(drafts.mailboxId, mailboxId), eq(drafts.status, "sent"))).limit(1);
  if (draft.length > 0) return true;
  // An owed copy recorded as the removal ran: the next open's unfinished-removal step takes it.
  const owed = await db.select({ id: outboundSentCopies.sendId }).from(outboundSentCopies)
    .where(eq(outboundSentCopies.mailboxId, mailboxId)).limit(1);
  return owed.length > 0;
}

/**
 * How many rows this install still holds for a mailbox — the wipe's own read-back, for tests and
 * for a caller that wants to log what it removed. Counts MESSAGES alone: every other table in the
 * list hangs off one, so a message count of zero with children left behind is an FK violation the
 * database would not have permitted.
 */
export async function mirroredMessageCount(db: LocalDb, mailboxId: string): Promise<number> {
  const [row] = await db
    .select({ n: dialect(db).castInt(sql`count(*)`).mapWith(Number) as unknown as SQL<number> })
    .from(messages)
    .where(eq(messages.mailboxId, mailboxId));
  return row?.n ?? 0;
}

/**
 * HAS THIS MAILBOX EVER PUT ANYTHING IN THE MIRROR, AND HAS ANYTHING BEEN WRITTEN OFF —
 * the two facts the first-sync state is derived from, in one read each.
 *
 * `limit(1)` and never a count: the question is "any", it is asked on every unsettled drain, and
 * both columns are indexed by `mailboxId`. `wroteOff` tells an EMPTY mailbox apart from one whose
 * mail could not be stored — the ingest's quarantine writes a `message_failures` row when a
 * message exhausts its attempts. Read only where there are no messages at all: one written-off
 * message among thousands of good ones says nothing about the first sync.
 */
export async function mirroredFirstSyncFacts(
  db: LocalDb, mailboxId: string,
): Promise<{ hasMessage: boolean; wroteOff: boolean }> {
  const seen = await db
    .select({ id: messages.id }).from(messages)
    .where(eq(messages.mailboxId, mailboxId)).limit(1);
  if (seen.length > 0) return { hasMessage: true, wroteOff: false };
  const failed = await db
    .select({ id: messageFailures.id }).from(messageFailures)
    .where(eq(messageFailures.mailboxId, mailboxId)).limit(1);
  return { hasMessage: false, wroteOff: failed.length > 0 };
}
