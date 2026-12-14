import { and, eq, exists, inArray, isNull, or, sql } from "drizzle-orm";
import {
  accountPass,
  assertAccountOrganizes,
  auditAction,
  auditLog,
  automaticThreadAdmissionRule,
  contacts,
  fencedAccountWrite,
  folderState,
  lockAccountMailboxes,
  lockAccountRuleKeys,
  messageBodies,
  messages,
  OrganizedElsewhereError,
  passProgress,
  readOwnAddresses,
  readPassProgress,
  recordChange,
  ruleMatchKeySql,
  rules as rulesTbl,
  SCREENER_FOLDER,
  writePassProgress,
  writeRuleUnderKey,
  type LedgerTx,
  type Tx,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import {
  acceptedConversations,
  admissionPromotionPage,
  correspondentsAmong,
  sendersWithRules,
  stillAccepted,
  undoThreadAdmission,
  undoWithdrawnThreadAdmissions,
  type Admitted,
  heldLettersReplyingIntoAccepted,
  heldRepliesWhere,
  makeDrizzleRepo,
  type ThreadAdmissionEvidence,
} from "@trafficflow/core/adapters/drizzle-repo";
/* The mail leaf, never the barrel: the local engines bundle this pass. */
import {
  DEFAULT_OHBOX_POLICY,
  evaluateRules,
  silentLogger,
  THREAD_ADMITTED_AUDIT,
  type Logger,
} from "@trafficflow/core/mail";
import { ruleMatchKey } from "@trafficflow/core/rule-order";
import { ruleInputOf, upsertDesired } from "./rule-pass.js";

/* THE SCREENER'S THREAD ADMISSIONS (owner, 7 Dec 2026): "if someone replies to a message that I
 * accepted into my ohbox, they are allowed to enter my ohbox automatically"; "its participants do get
 * the screener rule. However I would be able to change an individual's screener status afterwards,
 * without overwriting all others".
 *
 * Three walks over the one predicate the gate's thread arm reads (`correspondent.ts#acceptedConversations`),
 * every write re-asking it under the locks every rules writer takes:
 *  1. Undo: a sender let in through a conversation the person no longer accepts loses what this arm
 *     wrote (their rule, the contact it created) and their letters it let in wait in the Screener again,
 *     whether or not the rule had been written yet: the gate's admission record (an audit row naming the
 *     letter, the conversation and whether it created the contact) is where both orders start. A sender
 *     the person changed by hand since (a press, a name, a note, a rule of their own) keeps everything.
 *  2. A reply the gate let in at ingest gets its author's own sender rule: an Ohbox rule on that one
 *     address (never the domain), marked with the conversation. The ingest must not take the rule-key lock.
 *  3. Held replies into an accepted conversation are released, each letter on its own evidence and only
 *     into the conversation it is filed in: never a sender's other held mail.
 * Counts only. */

/** Letters, rules or admissions one walk examines per run. */
const THREAD_ADMISSION_PAGE = 200;
/** Admission records one run reads, the newest first. */

const OHBOX = "INBOX";

const ledger = (tx: Tx): LedgerTx => tx as unknown as LedgerTx;

export interface ThreadAdmissionDeps {
  accountId: string;
  log?: Logger;
  now?: () => Date;
  /** Test seam. Default {@link THREAD_ADMISSION_PAGE}. */
  page?: number;
}

export interface ThreadAdmissionResult {
  /** Sender rules written for authors the gate or this pass let in. */
  ruled: number;
  /** Held letters released to the Ohbox. */
  released: number;
  /** Senders re-held because the conversation they came through is no longer accepted. */
  undone: number;
}

/** THE PASS, for ONE account. Promotion and Undo page independently over open admissions. */
export async function screenerThreadAdmissionPass(
  db: Tx,
  deps: ThreadAdmissionDeps,
): Promise<ThreadAdmissionResult> {
  const log = deps.log ?? silentLogger;
  const now = deps.now?.() ?? new Date();
  const page = deps.page ?? THREAD_ADMISSION_PAGE;
  const { accountId } = deps;
  const result: ThreadAdmissionResult = { ruled: 0, released: 0, undone: 0 };

  const promotion = accountPass("screener_thread_promotion", accountId);
  const { cursor } = await readPassProgress(db, promotion);
  const { admitted, next } = await admissionPromotionPage(db, accountId, page, cursor);
  result.undone = await undoWithdrawnThreadAdmissions(db, accountId, { now, page, apply: undoOne });

  // 2: authors the gate let in at ingest, still without their own rule.
  const ruled = await sendersWithRules(db, accountId, [...admitted.keys()]);
  for (const a of admitted.values()) {
    if (ruled.has(a.address)) continue;
    const r = await admit(db, accountId, { ...a, recorded: a.messageIds }, [], now);
    if (r === null) break;
    result.ruled += r.ruled;
  }
  if (next !== cursor) {
    await fencedAccountWrite(db, { accountId }, (tx) =>
      writePassProgress(
        tx,
        promotion,
        { cursor: next },
        {
          now,
          when: cursor === null ? isNull(passProgress.cursor) : eq(passProgress.cursor, cursor),
        },
      ),
    );
  }

  // 3: held replies, each letter on its own evidence, grouped by author.
  const sender = sql`lower(${messages.fromAddress})`;
  const admittedInThread = db
    .select({ id: rulesTbl.id })
    .from(rulesTbl)
    .where(
      and(
        automaticThreadAdmissionRule(accountId),
        eq(ruleMatchKeySql(rulesTbl.match), sender),
        eq(rulesTbl.admittedThreadId, messages.threadId),
      ),
    );
  const held = await heldRepliesWhere(
    db,
    accountId,
    and(
      organizedHereSql(),
      or(
        and(
          sql`not exists (select 1 from ${contacts} tc where tc.account_id = ${accountId} and lower(tc.address) = ${sender})`,
          sql`not exists (select 1 from ${rulesTbl} tr where tr.account_id = ${accountId} and tr.kind = 'sender'
            and ${ruleMatchKeySql(sql`tr.match`)} = ${sender})`,
        ),
        exists(admittedInThread),
      ),
    )!,
    page,
  );
  const found = await acceptedConversations(
    db,
    accountId,
    held.map((h) => h.question),
  );
  const byAuthor = new Map<string, { threadId: string; cited: string; ids: string[] }>();
  held.forEach((h, i) => {
    const ev = found.get(i);
    if (!ev || h.threadId !== ev.threadId) return;
    const mine = byAuthor.get(h.author);
    if (!mine) byAuthor.set(h.author, { threadId: ev.threadId, cited: ev.citedMessageId, ids: [h.id] });
    else if (mine.threadId === ev.threadId) mine.ids.push(h.id);
  });
  for (const [address, { threadId, cited, ids }] of byAuthor) {
    const r = await admit(
      db,
      accountId,
      { address, threadId, citedMessageId: cited, recorded: [] },
      ids,
      now,
    );
    if (r === null) break;
    result.ruled += r.ruled;
    result.released += r.released;
  }

  if (result.ruled + result.released + result.undone > 0) {
    log.info("screener_thread_admission", {
      accountId,
      resolved: result.ruled,
      moved: result.released,
      cleared: result.undone,
      reason:
        "people who replied in a conversation the person accepted into the Ohbox are accepted senders, " +
        "and those let in through a conversation the person no longer accepts wait in the Screener again",
    });
  }
  return result;
}

/** On a mailbox this install organizes and still serves. */
function organizedHereSql() {
  return sql`not exists (
    select 1 from mailboxes mb
     where mb.id = ${messages.mailboxId}
       and (mb.status = 'disabled' or mb.organizer_role <> 'organizer')
  )`;
}

async function undoOne(
  db: Tx,
  accountId: string,
  admission: Admitted & { ruleId: string | null },
  now: Date,
): Promise<boolean> {
  const wrote = await correspondentsAmong(db, {
    accountId,
    senders: [admission.address],
    references: new Map(),
  });
  return undoThreadAdmission(db, accountId, admission, now, {
    wroteTo: wrote.get(admission.address)?.named === true,
    writePlacement: (tx, row) => upsertDesired(tx, row, SCREENER_FOLDER, now),
  });
}

/** A held letter as the rule evaluator reads it, for the rules a person wrote since it was held. */
interface RuleLetter {
  fromAddress: string;
  subject: string;
  headers: unknown;
  text: string | null;
  to: unknown;
  cc: unknown;
}

function addressListOf(value: unknown): Array<{ name: null; address: string }> {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      // A stored recipient list that is no JSON names nobody: no rule about a recipient can match it.
      return [];
    }
  }
  if (!Array.isArray(v)) return [];
  return v
    .map((e) => (e && typeof e === "object" ? (e as { address?: unknown }).address : undefined))
    .filter((a): a is string => typeof a === "string")
    .map((address) => ({ name: null, address }));
}

function storedHeaders(value: unknown): Record<string, string[]> {
  let headers = value;
  if (typeof headers === "string") {
    try {
      headers = JSON.parse(headers);
    } catch {
      // A stored header map that is no JSON names no header: no rule about one can match it.
      headers = {};
    }
  }
  return (headers ?? {}) as Record<string, string[]>;
}

/**
 * ONE SENDER ACCEPTED THROUGH ONE CONVERSATION, in one transaction, in the order a press keeps: the
 * rule-key lock, the account's mailbox rows, then everything asked again under them — the
 * conversation, each letter's own evidence (only `ids`, only letters filed in that conversation), and
 * the rules a person wrote since (any rule about the sender, a paused one or a domain's or a header's,
 * leaves everything as it is). Then the sender's rule, the contact, the letters. `null` when this
 * install organizes none of the account's mailboxes.
 */
async function admit(
  db: Tx,
  accountId: string,
  a: Pick<Admitted, "address" | "threadId" | "citedMessageId"> & { recorded: readonly string[] },
  ids: readonly string[],
  now: Date,
): Promise<{ ruled: number; released: number } | null> {
  const { address, threadId } = a;
  const result = await fencedAccountWrite(db, { accountId }, async (tx) => {
    try {
      await assertAccountOrganizes(tx, accountId);
    } catch (err) {
      if (err instanceof OrganizedElsewhereError) return null;
      throw err;
    }
    await lockAccountRuleKeys(tx, accountId);
    await lockAccountMailboxes(tx, accountId);
    if (!(await stillAccepted(tx, accountId, a))) return { ruled: 0, released: 0 };
    const repo = makeDrizzleRepo(tx as unknown as Parameters<typeof makeDrizzleRepo>[0]);
    const rules = await repo.listRules(accountId);
    const admissionRule =
      ids.length === 0
        ? undefined
        : rules.find((rule) => rule.admittedThreadId === threadId && ruleMatchKey(rule.match) === address);
    const otherRules = admissionRule ? rules.filter((rule) => rule.id !== admissionRule.id) : rules;
    // Each letter's own evidence, the person's rules asked of its own text as the evaluator reads it.
    const evidence =
      ids.length === 0
        ? new Map<string, ThreadAdmissionEvidence>()
        : await heldLettersReplyingIntoAccepted(tx, accountId, ids, rules);
    const letters =
      ids.length === 0
        ? []
        : await tx
            .select({
              messageId: messages.id,
              mailboxId: messages.mailboxId,
              observedFolder: folderState.observedFolder,
              fromAddress: messages.fromAddress,
              subject: messages.subject,
              headers: messageBodies.headers,
              text: messageBodies.text,
              to: messages.toAddresses,
              cc: messages.ccAddresses,
            })
            .from(folderState)
            .innerJoin(messages, eq(messages.id, folderState.messageId))
            .innerJoin(messageBodies, eq(messageBodies.messageId, messages.id))
            .where(
              and(
                eq(messages.accountId, accountId),
                inArray(messages.id, [...ids]),
                eq(sql`lower(${messages.fromAddress})`, address),
                eq(folderState.desiredFolder, SCREENER_FOLDER),
                eq(folderState.lastSetBy, "us"),
                isNull(messages.deletedAt),
                eq(messages.threadId, threadId),
                organizedHereSql(),
              ),
            );
    const own = await readOwnAddresses(tx, accountId);
    const known = {
      addresses: new Set([address]),
      inferred: new Set<string>(),
      lists: new Map<string, Set<string>>(),
    };
    const ruledAbout = (letter: RuleLetter) =>
      evaluateRules({
        msg: ruleInputOf(
          {
            fromAddress: letter.fromAddress,
            fromName: null,
            subject: letter.subject,
            headers: storedHeaders(letter.headers),
            bodyText: letter.text ?? "",
            senderCheck: null,
            senderCheckBrand: null,
          },
          {
            // Include recipients for the person's rules. Only the thread evidence can establish identity.
            canonical: { messageIdHeader: null, bodyHash: "" },
            to: addressListOf(letter.to),
            cc: addressListOf(letter.cc),
          },
        ),
        rules: otherRules,
        knownSenders: known,
        auth: "pass",
        ohboxPolicy: DEFAULT_OHBOX_POLICY,
        ownAddresses: own,
        identity: null,
      }).source === "rule";
    // The letters already let in through the conversation, as the evaluator reads them: a rule a person
    // wrote since about any of them (a body or a header term included) leaves the sender as it is.
    const recorded =
      a.recorded.length === 0
        ? []
        : await tx
            .select({
              fromAddress: messages.fromAddress,
              subject: messages.subject,
              headers: messageBodies.headers,
              text: messageBodies.text,
              to: messages.toAddresses,
              cc: messages.ccAddresses,
            })
            .from(messages)
            .innerJoin(messageBodies, eq(messageBodies.messageId, messages.id))
            .where(and(eq(messages.accountId, accountId), inArray(messages.id, [...a.recorded])));
    const probe: RuleLetter = { fromAddress: address, subject: "", headers: {}, text: null, to: [], cc: [] };
    if (
      ruledAbout(probe) ||
      recorded.some(ruledAbout) ||
      otherRules.some((r) => r.kind === "sender" && ruleMatchKey(r.match) === address)
    ) {
      return { ruled: 0, released: 0 };
    }
    const moving = letters.filter((l) => evidence.get(l.messageId)?.threadId === threadId && !ruledAbout(l));
    if (ids.length > 0 && moving.length === 0) return { ruled: 0, released: 0 };

    let ruleId = admissionRule?.id ?? null;
    let contactCreated = false;
    if (ruleId === null) {
      const wrote = await writeRuleUnderKey(tx, {
        accountId,
        now,
        overExisting: "skip",
        key: { kind: "sender", match: ruleMatchKey(address), subjectContains: null, bodyContains: null },
        match: address,
        diff: () => ({}),
        insert: {
          destination: OHBOX,
          provenance: "promoted",
          enabled: true,
          priority: 0,
          retroRequestedAt: null,
          personDecidedAt: null,
          admittedThreadId: threadId,
          createdAt: now,
          updatedAt: now,
        },
      });
      if (wrote.op === "skipped" || wrote.op === "refused") return { ruled: 0, released: 0 };
      ruleId = wrote.ruleId;
      const created = await tx
        .insert(contacts)
        .values({ accountId, address, source: "thread_admission" })
        .onConflictDoNothing({ target: [contacts.accountId, contacts.address] })
        .returning({ id: contacts.id });
      contactCreated = created.length > 0;
    }

    const locked =
      moving.length === 0
        ? []
        : await dialect(tx).forUpdate(
            tx
              .select({ messageId: folderState.messageId })
              .from(folderState)
              .where(
                and(
                  inArray(
                    folderState.messageId,
                    moving.map((m) => m.messageId),
                  ),
                  eq(folderState.desiredFolder, SCREENER_FOLDER),
                ),
              ),
          );
    const stillHeld = new Set(locked.map((l) => l.messageId));
    let released = 0;
    for (const m of moving) {
      if (!stillHeld.has(m.messageId)) continue;
      const ev = evidence.get(m.messageId)!;
      await upsertDesired(tx, m, OHBOX, now, threadId);
      await recordChange(ledger(tx), {
        accountId,
        entityType: "message",
        entityId: m.messageId,
        op: "move",
        meta: { from: SCREENER_FOLDER, to: OHBOX },
      });
      await tx.insert(auditLog).values({
        accountId,
        action: auditAction(THREAD_ADMITTED_AUDIT),
        payload: {
          mailboxId: m.mailboxId,
          messageId: m.messageId,
          threadId,
          citedMessageId: ev.citedMessageId,
          via: ev.via,
          corroboration: ev.corroboration,
          namedBy: ev.namedBy,
          ruleId,
          contactCreated: contactCreated && released === 0,
          from: SCREENER_FOLDER,
          to: OHBOX,
        },
        inverse: { messageId: m.messageId, from: OHBOX, to: SCREENER_FOLDER },
      });
      released++;
    }
    return { ruled: admissionRule === undefined ? 1 : 0, released };
  });
  if (result && (result.ruled > 0 || result.released > 0))
    await undoWithdrawnThreadAdmissions(db, accountId, { threadId, now, apply: undoOne });
  return result;
}
