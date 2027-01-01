import { createHash } from "node:crypto";
import { requireActiveThread } from "./active-thread.js";
import { draftSavedBy, hasEditedQuotedHistory } from "@trafficflow/core/outbound-text";
import { SEND_MAX_ATTACHMENT_PARTS } from "@trafficflow/core/attachment-limits";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import {
  carryBinding, claimIdempotencyKey, drafts, endDraftFiles, keepDraftFiles, livingDraftFileIds, mailboxes, messages, outboundSends, parkDraftFiles, readIdempotencyKey, takeParkedDraftFiles, recordChange, recordChanges, settleIdempotencyKey,
  threads, unavailableDraftQuoteSources, withoutErasedDraftHistory, type LedgerTx, type Tx,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import {
  DRAFT_BODY_MAX_BYTES, createLogger, draftBodyOverCeiling, utf8ByteLength,
} from "@trafficflow/core/mail";
import { withAccountTx, type ServiceContext } from "./context.js";
import { IdempotencyRaceLost, ServiceError } from "./errors.js";
import { materializeDraft } from "./dto/materialize.js";
import type { CreateDraftBody, DraftDTO, DraftForwardSource, DraftReplyAlternate, EmailAddress, PatchDraftBody, SendResolution } from "@ohmail/wire";
import { readDraftForwardSources } from "./forward-draft-sources.js";
import { draftContentRevision, draftSavedAs } from "./draft-revision.js";
import { DRAFT_HTML_CAP_BYTES, htmlByteLength, serializeDraftBody } from "./outbound-html.js";

// The per-MESSAGE ceiling, imported rather than restated: two ceilings on one list that can
// disagree is how the reply-all regression happened. See {@link DRAFT_MAX_RECIPIENTS}.
// The per-MESSAGE ceiling and the staleness cutoff, imported rather than restated: `resolve`
// refuses an attempt younger than this window because it may still be running, and a second
// spelling of that number is a second answer to "is this send over".
import { SEND_MAX_RECIPIENTS, SEND_STALE_AFTER_MS, forwardPartsList, readForwardParts } from "./send-service.js";

/**
 * Where a person's answer for a stuck send is recorded — the same `service` the machine's own
 * endings use (`send_phases`), so one log read shows both ways a send can finish.
 */
const resolveLog = createLogger({ service: "send" });

function readAttachmentNames(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > SEND_MAX_ATTACHMENT_PARTS
    || value.some((name) => typeof name !== "string" || name.length === 0 || name.length > 255 || name.includes("\0"))) {
    throw new ServiceError("validation_failed", 400, "Invalid draft attachment names.");
  }
  return value;
}

/**
 * For `create`: claim the idempotency row INSIDE the transaction that writes the draft.
 *
 * The caller supplies the response because the route's response is not the draft DTO â the
 * `POST /messages/:id/draft` route answers `202 { draftId }` â and the id only exists inside the
 * transaction. `response` is therefore a function of the row that was just written, evaluated
 * in-tx, exactly like `MessageService.move` stores its own materialized DTO in-tx.
 */
export interface DraftCreateIdempotency {
  key: string;
  requestHash: string;
  responseStatus: number;
  pending?: boolean;
  /**
   * `draft` is the row MATERIALIZED IN-TX, for the route whose response is the DTO itself
   * (`POST /drafts` answers 201 + the draft): a replay hands back the stored JSON verbatim,
   * so storing anything narrower than the original answer would make the replayed create a
   * different response â the adapter reads `id` off it and a missing field is a client-side
   * failure for a create that succeeded. The AI route keeps ignoring it (`202 {draftId}`).
   */
  response: (r: { draftId: string; seq: number; draft: DraftDTO }) => unknown;
}

/**
 * How many addresses one recipient field may name (`to`, `cc`, `bcc` each). This bounds a STORED
 * COLUMN, not the send: the per-message ceiling is `SEND_MAX_RECIPIENTS` (500) in
 * `SendService.reserve`, where the count becomes one `RCPT TO` per address. It IS
 * `SEND_MAX_RECIPIENTS`, a correction: it was 100 per field on the reading that 100 is far above
 * what a person types — but Reply All copies the received audience into `to` and `cc`, so the
 * tighter ceiling refused a draft the product itself had just composed. Two ceilings on one list
 * must not disagree, so there is one number. Per field because this function sees one field;
 * `reserve` totals all three — the draft is storage, the send is the network.
 */
export const DRAFT_MAX_RECIPIENTS = SEND_MAX_RECIPIENTS;

/**
 * The longest ADDRESS one recipient entry may carry. 254, not 320 — the citation read properly:
 * RFC 5321 §4.5.3.1 gives 64 octets local + 255 domain (where 320 comes from), but the same
 * section caps the complete FORWARD PATH at 256 octets including the angle brackets, so a usable
 * mailbox is at most 254. Anything longer is not an address a transport will deliver; refusing it
 * here is telling the truth earlier. Measured in UTF-16 code units, which for SMTPUTF8 addresses
 * is LOOSER, deliberately: being generous costs a stored column and a bounce the transport would
 * send anyway, while being strict on a count that is not the RFC's would refuse addresses on the
 * wrong arithmetic.
 */
export const RECIPIENT_ADDRESS_MAX_CHARS = 254;

/**
 * The longest SUBJECT a draft may carry — a PRODUCT ceiling, not an RFC one. It was 998, on the
 * reading that RFC 5322 §2.1.1 caps a header line — but that is a LINE limit: a long subject is
 * legally FOLDED, Nodemailer folds on the way out, and a received message may carry one far
 * longer. `replySubject` inherits a received subject verbatim, so the 998 version refused the
 * first autosave of a reply to real mail. 8 192 characters instead — ours, deliberately generous;
 * its job is only to make the value BOUNDED so `POST /drafts` has a worst legal body that can be
 * calculated, which `input-bounds-census.test.ts` calculates against the request door.
 */
export const DRAFT_SUBJECT_MAX_CHARS = 8192;

/**
 * The longest DISPLAY NAME one recipient entry may carry. It exists because {@link
 * DRAFT_MAX_RECIPIENTS} bounds the COUNT and the entries were unbounded strings; together the two
 * make the recipient half of a draft body a computable maximum (`input-bounds-census.test.ts`).
 * 100, down from 200: raising the count ceiling to 500 multiplied the worst legal body by five,
 * and the census failed on the arithmetic. The resolution is what the fleet's smallest door
 * forces: the managed host caps requests at 4.5 MB, and 3 × 500 × (254 + 100) × 6 + 262 144 + 49
 * 152 ≈ 3.34 MB fits under both doors. 100 characters is a display NAME, so the shorter number
 * refuses nothing anybody sends.
 */
export const RECIPIENT_NAME_MAX_CHARS = 100;

/** The body of a draft's create and of its patch, and a held send's answer: declared with the wire's vocabulary. */

/** A mutation's result: the DTO plus the change_log seq to echo as `X-Sync-Seq`. */
export interface DraftMutation {
  draft: DraftDTO;
  seq: number;
}

/**
 * THE DRAFT AS A WRITE LEFT IT, read while its row is still held. A read after the commit can meet another
 * device's later words, and the caller would take their version for its own and write over them.
 */
export async function draftAsWritten(ctx: ServiceContext, tx: Tx, id: string): Promise<DraftDTO> {
  const draft = await materializeDraft(carryBinding(ctx.db, tx), ctx.accountId, id);
  if (!draft) throw new ServiceError("not_found", 404, "draft not found");
  return draft;
}

/** Where the receipt of a save under this Idempotency-Key is kept: apart from the creates', whose keys saves may share. */
export const draftSaveReceipt = (key: string): string => `save:${key}`;

/** An edit's result. `seq` is null for a restatement of a sent row, which writes nothing. */
export interface DraftUpdate {
  draft: DraftDTO;
  seq: number | null;
  /** A save repeated under its key changed nothing: when it first left the draft as it is. */
  savedAt?: string;
}

/**
 * The statuses that mean "an attempt is still on record", and why there is exactly one list.
 * `pending` is an invocation live right now (or one that died holding the reservation);
 * `unverified` is the ambiguous ending — SMTP said nothing conclusive and the minted Message-ID
 * was not in Sent. Both are open questions about mail somebody may have received, and while one
 * stands the draft is the account's only copy. `sent` and `failed` are NOT here — the correction
 * this list records: they are LEDGER ENTRIES ABOUT THE PAST, and neither is a reason to keep the
 * text. The old predicate was "does a row exist", which made a definitively-failed send's draft
 * undeletable for ever.
 */
const SEND_ON_RECORD_STATUSES = ["pending", "unverified"] as const;

/**
 * The two draft statuses a person can be stuck in, and the only ones {@link DraftsService.resolve}
 * moves. `unverified` is the server's own word for an ambiguous ending; `sending` is a row whose
 * attempt never came back to say anything at all. Both hold the only copy of a message and
 * neither has a clock that will free it, so both answer to the same two verbs.
 */
const HELD_DRAFT_STATUSES = ["unverified", "sending"] as const;

/** The files of a draft as one value: a client that saw the same ids says the same. */
const digestOf = (ids: readonly string[]): string => createHash("sha256").update(JSON.stringify(ids)).digest("hex");

export class DraftsService {
  /**
   * Is an attempt still on record for this draft? One predicate, three callers. Takes `tx` rather
   * than `ctx` because every caller asks INSIDE the transaction about to act on the answer, after
   * taking `FOR UPDATE` on the draft row. That order is the whole race: `SendService.reserve`
   * inserts its reservation in another transaction, and that INSERT takes `FOR KEY SHARE` on the
   * draft for the foreign key. `FOR UPDATE` is the one row-lock mode that conflicts with it, so a
   * concurrent reserve either lands before this read (and is seen) or blocks until after the
   * caller commits. A predicate reading this table without that lock would answer about the past.
   */
  private async sendOnRecord(tx: Tx, accountId: string, draftId: string): Promise<boolean> {
    const [row] = await tx.select({ id: outboundSends.id }).from(outboundSends)
      .where(and(
        eq(outboundSends.draftId, draftId),
        eq(outboundSends.accountId, accountId),
        inArray(outboundSends.status, [...SEND_ON_RECORD_STATUSES]),
      ))
      .limit(1);
    return row !== undefined;
  }

  /**
   * A DRAFT CHANGE THAT MAKES A ROW POINT AT A MESSAGE CARRIES THAT MESSAGE WITH IT.
   *
   * A windowed mirror pins whatever it is still using — a draft replying to a message pins that
   * message. A pin arriving for a message the client evicted BEFORE the pin existed protects a row
   * that is not there, so the reply renders a hole. Every other server writer of a pinning row
   * already re-emits the message beside it; this one did not. Emitted only when the change is what
   * ESTABLISHES the reference, and the message goes FIRST so a page boundary delivers the mail
   * before the thing that points at it. The draft's seq is the higher of the pair.
   */
  private async recordDraftChange(
    tx: LedgerTx, accountId: string, id: string, op: "create" | "update", pinned: string | null,
  ): Promise<bigint> {
    if (pinned === null) {
      return recordChange(tx, { accountId, entityType: "draft", entityId: id, op, meta: null });
    }
    const seqs = await recordChanges(tx, [
      { accountId, entityType: "message", entityId: pinned, op: "update", meta: null },
      { accountId, entityType: "draft", entityId: id, op, meta: null },
    ]);
    return seqs[1]!;
  }

  async get(ctx: ServiceContext, id: string): Promise<DraftDTO> {
    const dto = await materializeDraft(ctx.db, ctx.accountId, id);
    if (!dto) throw new ServiceError("not_found", 404, "draft not found");
    return dto;
  }

  /**
   * `create`'s validations, for both doors that make a draft: the row's values, every one checked
   * before the transaction opens.
   */
  private async draftValues(ctx: ServiceContext, body: CreateDraftBody) {
    const mailboxId = await this.validMailbox(ctx, body.mailboxId);
    const subject = this.validSubject(body.subject);
    const rich = this.richBody(body.html, body.body);
    const text = rich ? rich.text : this.validBody(body.body);
    const html = rich ? rich.html : null;
    if (html !== null) this.requireRichBodySize(html);
    const to = this.validAddresses(body.to, "to");
    const cc = this.validAddresses(body.cc, "cc");
    const bcc = this.validAddresses(body.bcc, "bcc");
    this.boundRecipientTotal([to, cc, bcc]);
    const forwardOf = body.forwardOfMessageId ?? null;
    this.refuseReplyAndForward(body.inReplyToMessageId ?? null, forwardOf);
    const forwardParts = body.forwardParts == null ? null : readForwardParts(body.forwardParts, forwardOf)!.sort();
    const forwardSources = readDraftForwardSources(body.forwardSources) ?? null;
    const attachmentNames = body.attachmentNames === undefined ? null : readAttachmentNames(body.attachmentNames);
    this.refuseThreadedSources(body.inReplyToMessageId ?? null, forwardOf, forwardSources);
    const replyAlternate = this.validReplyAlternate(body.replyAlternate) ?? null;
    return {
      replyAlternate,
      mailboxId, threadId: body.threadId ?? null, inReplyToMessageId: body.inReplyToMessageId ?? null,
      forwardOfMessageId: forwardOf, forwardParts, forwardSources, attachmentNames, subject, body: text, html, to, cc, bcc,
      rationale: body.rationale ?? null,
    };
  }

  private validReplyAlternate(value: unknown): DraftReplyAlternate | null | undefined {
    if (value === undefined || value === null) return value;
    const alternate = value as Partial<DraftReplyAlternate>;
    if ((alternate.shown !== "draft" && alternate.shown !== "yours")
        || typeof alternate.text !== "string" || typeof alternate.html !== "string") {
      throw new ServiceError("validation_failed", 400, "invalid reply alternate");
    }
    if (!alternate.html) return { shown: alternate.shown, text: this.validBody(alternate.text), html: "" };
    this.requireRichBodySize(alternate.html);
    const rich = serializeDraftBody(alternate.html);
    return { shown: alternate.shown, text: this.validBody(rich.text), html: rich.html };
  }

  private refuseThreadedSources(reply: string | null, forward: string | null, sources: DraftForwardSource[] | null): void {
    if (sources?.length && (reply || forward)) {
      throw new ServiceError("validation_failed", 400, "Message attachments need a new message.");
    }
  }

  private async requireOwnedSources(tx: Tx, ctx: ServiceContext, sources: readonly DraftForwardSource[]): Promise<void> {
    if (!sources.length) return;
    const rows = await tx.select({ noForward: messages.noForward }).from(messages).where(and(
      eq(messages.accountId, ctx.accountId), isNull(messages.deletedAt), inArray(messages.id, sources.map(({ id }) => id)),
    ));
    if (rows.length !== sources.length) throw new ServiceError("not_found", 404, "forwarded message not found");
    if (rows.some(({ noForward }) => noForward)) {
      throw new ServiceError("forbidden", 403, "Sensitive messages must be forwarded individually.");
    }
  }

  /** `create`'s ownership reads, inside the write and before the row exists: thread, reply and forward targets. */
  private async requireOwnedTargets(
    tx: Tx, ctx: ServiceContext, v: Awaited<ReturnType<DraftsService["draftValues"]>>,
  ): Promise<void> {
    // Same order and same ownership rule as `update`: the reply-target thread is read
    // (key-share) BEFORE the draft row exists, and another account's thread id is a 404.
    if (v.threadId) {
      // KEY SHARE, and the strength travels with the call: it blocks a DELETE of the parent
      // without blocking ordinary updates to it, which is the whole reason this read is not the
      // exclusive lock. Promoting it while porting would serialize traffic this deliberately
      // lets past.
      const t = await dialect(ctx.db).forUpdate(
        tx.select({ id: threads.id }).from(threads)
          .where(and(eq(threads.id, v.threadId), eq(threads.accountId, ctx.accountId))),
        { mode: "key share" });
      if (t.length === 0) throw new ServiceError("not_found", 404, "thread not found");
      await requireActiveThread(tx, ctx.accountId, v.threadId);
    }
    await this.requireOwnedReplyTarget(tx, ctx, v.inReplyToMessageId);
    await this.requireOwnedReplyTarget(tx, ctx, v.forwardOfMessageId, "forwarded message not found");
    if (v.forwardSources) await this.requireOwnedSources(tx, ctx, v.forwardSources);
  }

  async create(
    ctx: ServiceContext,
    body: CreateDraftBody,
    /** `filesOf`: the discarded draft whose waiting files are this letter's again. */
    opts: { idempotency?: DraftCreateIdempotency; filesOf?: string } = {},
  ): Promise<DraftMutation> {
    const v = await this.draftValues(ctx, body);
    const now = ctx.now();

    /* THROUGH THE SEAM, WITH THE MAILBOX. `validMailbox` above ran before this transaction — a
       second tab can erase that mailbox in between, and `drafts.mailbox_id` keys to a row the
       mailbox sweep LEAVES standing, so the key accepts the insert and the draft's body and
       recipients come back under a mailbox the person removed. */
    return withAccountTx(ctx, async (tx) => {
      await this.requireOwnedTargets(tx, ctx, v);
      const { rich, alternate } = await this.removeUnavailableHistory(tx, ctx.accountId,
        { text: v.body, html: v.html }, v.replyAlternate);
      const content = { ...v, body: rich?.text ?? v.body, html: rich ? rich.html : v.html, replyAlternate: alternate ?? null };
      const [row] = await tx.insert(drafts).values({
        accountId: ctx.accountId, ...content,
        status: "draft",
        savedBy: opts.idempotency ? draftSavedAs(content, draftSavedBy(opts.idempotency.key)) : null,
        createdAt: now, updatedAt: now,
      }).returning({ id: drafts.id });
      if (opts.filesOf !== undefined) {
        await takeParkedDraftFiles(tx, dialect(ctx.db), ctx.accountId, opts.filesOf, row!.id, () => ctx.now());
      }
      const s = await this.recordDraftChange(
        tx, ctx.accountId, row!.id, "create", v.inReplyToMessageId ?? v.forwardOfMessageId,
      );
      // The stored response commits atomically with the draft, closing the
      // commit-then-crash window in which a retry would store a SECOND draft.
      const draft = await draftAsWritten(ctx, tx, row!.id);
      if (opts.idempotency) {
        // In-tx on purpose, TWICE over: the row only exists inside this transaction, and the
        // stored response must be the answer the FIRST request gives â so the first 201 also
        // RETURNS this snapshot rather than re-reading after commit, where a concurrent
        // mutation (a thread merge repointing the row) could make the live answer differ
        // from every later replay of the same key.
        const saveReceipt = opts.idempotency.pending ? settleIdempotencyKey : claimIdempotencyKey;
        const claimed = await saveReceipt(tx, {
          accountId: ctx.accountId,
          key: opts.idempotency.key,
          requestHash: opts.idempotency.requestHash,
          responseStatus: opts.idempotency.responseStatus,
          responseJson: opts.idempotency.response({ draftId: row!.id, seq: Number(s), draft }),
          seq: Number(s),
          now,
        });
        // A LOST claim = a concurrent same-key request committed first. Throwing rolls THIS
        // transaction back (the draft included) and `withIdempotency` replays the winner.
        if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
      }
      return { draft, seq: Number(s) };
    }, { mailboxId: v.mailboxId });
  }

  /**
   * A DRAFT MADE ONCE PER KEY — an invitation's answer (`invitation-answer-draft.ts`): `create`'s
   * validations and its mailbox seam, the insert resolved on `drafts.workflow_dedup_key`. A second
   * call under the key makes nothing and answers the draft the first one made, as it now stands.
   * `createdAt` is read inside the write, after the targets are held, and stamps a new row (the
   * answer's own instant, under the caller's own lock); an existing row keeps its own.
   */
  async createOnce(
    ctx: ServiceContext, body: CreateDraftBody, onceKey: string,
    opts: { createdAt?: (tx: Tx) => Promise<Date> } = {},
  ): Promise<{ id: string; status: string; createdAt: Date; created: boolean }> {
    const v = await this.draftValues(ctx, body);
    const now = ctx.now();
    return withAccountTx(ctx, async (tx) => {
      await this.requireOwnedTargets(tx, ctx, v);
      const createdAt = opts.createdAt === undefined ? now : await opts.createdAt(tx);
      const [made] = await tx.insert(drafts).values({
        accountId: ctx.accountId, ...v, status: "draft", workflowDedupKey: onceKey, createdAt, updatedAt: now,
      }).onConflictDoNothing({ target: drafts.workflowDedupKey })
        .returning({ id: drafts.id, status: drafts.status, createdAt: drafts.createdAt });
      if (made !== undefined) {
        await this.recordDraftChange(tx, ctx.accountId, made.id, "create", v.inReplyToMessageId ?? v.forwardOfMessageId);
        return { ...made, created: true };
      }
      const [held] = await tx.select({ id: drafts.id, status: drafts.status, createdAt: drafts.createdAt }).from(drafts)
        .where(and(eq(drafts.workflowDedupKey, onceKey), eq(drafts.accountId, ctx.accountId)))
        .limit(1);
      // The key names its account, so another account's row under it is a collision of digests.
      if (held === undefined) throw new ServiceError("conflict", 409, "this draft's key is held elsewhere");
      return { ...held, created: false };
    }, { mailboxId: v.mailboxId });
  }

  /** PUT/PATCH /drafts/:id â full/partial edit of the composable fields. */
  async update(
    ctx: ServiceContext, id: string, patch: PatchDraftBody, opts: { ifContentRevision?: string; receiptKey?: string } = {},
  ): Promise<DraftUpdate> {
    // An edit answers a scheduled-send failure â the sentence must not outlive the words it was
    // about, so any edit clears it. A `scheduled` row itself refuses edits below.
    const set: Record<string, unknown> = {
      updatedAt: ctx.now(), sendError: null,
    };
    // THE SENDING MAILBOX MOVES WITH THE PICK â validated exactly as create validates it
    // (owned, not disabled), and only while the row is still a draft: the status predicate
    // is on the UPDATE itself (below), so a row that a concurrent send has already flipped
    // to `sending` cannot have its identity rewritten between a read and a write here.
    const movesMailbox = patch.mailboxId !== undefined;
    /* A save naming the row's OWN mailbox is no move: a draft kept from a removed mailbox stays
       editable from every client (`reserve` still refuses to send it). The refusal waits for the
       locked row, below, and stands only when the named mailbox is another one. */
    let refusedMove: ServiceError | null = null;
    if (movesMailbox) {
      try {
        set.mailboxId = await this.validMailbox(ctx, patch.mailboxId);
        set.sendName = null; // an appointment's name was about the mailbox the draft leaves
      } catch (e) {
        if (!(e instanceof ServiceError) || typeof patch.mailboxId !== "string" || patch.mailboxId === "") throw e;
        refusedMove = e;
      }
    }
    if (patch.subject !== undefined) set.subject = this.validSubject(patch.subject);
    const incomingRich = this.richBody(patch.html, patch.body);
    let plainOverRich = false;
    if (!incomingRich) {
      if (patch.html === null) set.html = null;
      if (patch.body !== undefined) {
        set.body = this.validBody(patch.body);
        // A PLAIN edit of a RICH draft is refused rather than resolved. Writing `body` alone
        // would leave the row holding two bodies that disagree â the html the sender still sees
        // in their editor, and the text every plaintext recipient would get â and silently
        // dropping the html to make them agree would delete formatting the user can see, in a
        // request that never mentioned it. Demoting a draft to plain text is legal and is spelt
        // out: send `html: null` in the SAME request. Asked of the locked row, below.
        if (patch.html === undefined) plainOverRich = true;
      }
    }
    const patched: EmailAddress[][] = [];
    if (patch.to !== undefined) { const v = this.validAddresses(patch.to, "to"); set.to = v; patched.push(v); }
    if (patch.cc !== undefined) { const v = this.validAddresses(patch.cc, "cc"); set.cc = v; patched.push(v); }
    if (patch.bcc !== undefined) { const v = this.validAddresses(patch.bcc, "bcc"); set.bcc = v; patched.push(v); }
    this.boundRecipientTotal(patched);
    if (patch.threadId !== undefined) set.threadId = patch.threadId ?? null;
    if (patch.inReplyToMessageId !== undefined) set.inReplyToMessageId = patch.inReplyToMessageId ?? null;
    if (patch.forwardOfMessageId !== undefined) set.forwardOfMessageId = patch.forwardOfMessageId ?? null;
    this.refuseReplyAndForward(patch.inReplyToMessageId ?? null, patch.forwardOfMessageId ?? null);
    const keptPatch = patch.forwardParts === undefined ? undefined
      : patch.forwardParts === null ? null : forwardPartsList(patch.forwardParts).sort();
    const incomingAlternate = this.validReplyAlternate(patch.replyAlternate);
    const sources = readDraftForwardSources(patch.forwardSources);
    if (sources !== undefined) set.forwardSources = sources;
    // The editor says which files the letter has, so an ended appointment's "not kept" mark is answered.
    if (patch.attachmentNames !== undefined) {
      set.attachmentNames = readAttachmentNames(patch.attachmentNames);
      set.sendFiles = 0;
    }

    return withAccountTx(ctx, async (tx) => {
      // A reply target moves FIRST, before the draft row is written: the FK check on the new
      // `thread_id` takes a key-share on the thread row, and every writer of a thread takes
      // thread rows before draft rows (the merge paths hold a thread FOR UPDATE while
      // repointing drafts) â the reversed order is a deadlock both sides pay as a 500. The
      // read is also the OWNERSHIP check the column never had: account isolation is absolute,
      // so another account's thread id is a 404, not a stored reference.
      if (patch.threadId) {
        const t = await dialect(ctx.db).forUpdate(
          tx.select({ id: threads.id }).from(threads)
            .where(and(eq(threads.id, patch.threadId), eq(threads.accountId, ctx.accountId))),
          { mode: "key share" });
        if (t.length === 0) throw new ServiceError("not_found", 404, "thread not found");
        await requireActiveThread(tx, ctx.accountId, patch.threadId);
      }
      await this.requireOwnedReplyTarget(tx, ctx, patch.inReplyToMessageId ?? null);
      await this.requireOwnedReplyTarget(tx, ctx, patch.forwardOfMessageId ?? null, "forwarded message not found");
      const { rich, alternate } = await this.removeUnavailableHistory(tx, ctx.accountId, incomingRich, incomingAlternate);
      /**
       * An attempt still on record FREEZES the words, for the reason it blocks the discard:
       * somebody may already hold a copy of exactly these words, and editing them would leave the
       * account's only record of what was sent saying something never sent. `failed` and `sent`
       * are not on record, so this refuses only the `unverified` case — resolve it first. AFTER
       * the thread read and BEFORE the UPDATE: the class takes thread rows before draft rows, and
       * the reversed order is a deadlock. A `FOR UPDATE`, not a plain read: only `FOR UPDATE`
       * serializes against `reserve`'s `FOR KEY SHARE`.
       */
      const [locked] = await dialect(ctx.db).forUpdate(tx.select({
        id: drafts.id, inReplyToMessageId: drafts.inReplyToMessageId,
        forwardOfMessageId: drafts.forwardOfMessageId, forwardParts: drafts.forwardParts,
        forwardSources: drafts.forwardSources, replyAlternate: drafts.replyAlternate,
        attachmentNames: drafts.attachmentNames,
        sendAt: drafts.sendAt, mailboxId: drafts.mailboxId, status: drafts.status, sendKey: drafts.sendKey,
        subject: drafts.subject, body: drafts.body, html: drafts.html, to: drafts.to, cc: drafts.cc, bcc: drafts.bcc,
        threadId: drafts.threadId, sendError: drafts.sendError, sendFiles: drafts.sendFiles, updatedAt: drafts.updatedAt,
      }).from(drafts)
        .where(and(eq(drafts.id, id), eq(drafts.accountId, ctx.accountId)))
        .limit(1));
      // A metadata save can echo the old body, including when Send saves the envelope first.
      if (rich && (locked?.html !== patch.html || rich !== incomingRich)) {
        if (rich.html !== null) this.requireRichBodySize(rich.html);
        set.html = rich.html;
        set.body = rich.text;
      }
      /* THE KEPT FILES FOLLOW THE FORWARD THE ROW WILL HOLD: a list needs one, and a patch that moves
         the forward to another original (or none) drops the old list unless it names a new one. */
      if (locked) {
        const forward = patch.forwardOfMessageId !== undefined ? patch.forwardOfMessageId ?? null : locked.forwardOfMessageId;
        if (keptPatch && forward === null) {
          throw new ServiceError("validation_failed", 400, "forwardParts needs forwardOf");
        }
        if (keptPatch !== undefined) set.forwardParts = keptPatch;
        else if (forward !== locked.forwardOfMessageId) set.forwardParts = null;
      }
      // The version pair belongs to the draft, including after its source mailbox is erased.
      // Older editors save the active body alone. Only an explicit patch replaces the other version.
      if (alternate !== undefined) set.replyAlternate = alternate;
      /* A SAVE ASKED AGAIN UNDER ITS KEY, whose answer was lost: the draft still holds these words, so nothing is
         written twice, and the answer says when they were. Planned or cancelled since, the draft carries a later time. */
      if (opts.receiptKey !== undefined && opts.ifContentRevision !== undefined && locked?.status === "draft" && locked.sendKey === null) {
        const now = draftContentRevision(locked);
        const receipt = await readIdempotencyKey(tx, ctx.accountId, draftSaveReceipt(opts.receiptKey), ctx.now());
        const left = receipt?.erasedAt ? null : receipt?.responseJson as { id?: unknown; contentRevision?: unknown; updatedAt?: unknown } | null | undefined;
        if (left?.id === id && left.contentRevision === now && typeof left.updatedAt === "string"
          && draftContentRevision({ ...locked, ...set } as typeof locked) === now) {
          return { draft: await draftAsWritten(ctx, tx, id), seq: null, savedAt: left.updatedAt };
        }
      }
      /* THE VERSION THIS EDIT WAS MADE ON. A draft moved off it (another window or device saved
         since) refuses the edit, writing nothing, so neither side's words are lost; one already
         holding exactly these words answers as written. Absent is unconditional, as before. */
      if (opts.ifContentRevision !== undefined && locked && locked.status === "draft" && locked.sendKey === null) {
        const now = draftContentRevision(locked);
        if (now !== opts.ifContentRevision) {
          if (draftContentRevision({ ...locked, ...set } as typeof locked) === now) return { draft: await draftAsWritten(ctx, tx, id), seq: null };
          throw new ServiceError(
            "draft_changed", 409,
            "this draft was changed in another window or on another device; nothing was saved",
          );
        }
      }
      if (plainOverRich && locked?.html != null) {
        throw new ServiceError(
          "validation_failed", 400,
          "this draft holds formatted text; send html, or send html: null to make it plain",
        );
      }
      if (refusedMove && locked?.mailboxId !== patch.mailboxId) throw refusedMove;
      if (locked) {
        // THE PAIR THE ROW WILL HOLD, read under its lock: a patch naming one side over a row
        // holding the other is the same refusal as naming both, never the CHECK's 500.
        const reply = patch.inReplyToMessageId !== undefined ? patch.inReplyToMessageId ?? null : locked.inReplyToMessageId;
        const forward = patch.forwardOfMessageId !== undefined ? patch.forwardOfMessageId ?? null : locked.forwardOfMessageId;
        this.refuseReplyAndForward(reply, forward);
        this.refuseThreadedSources(reply, forward, sources ?? locked.forwardSources);
        if (sources !== undefined) {
          const before = new Map(locked.forwardSources?.map(({ id, sha256 }) => [id, sha256]));
          await this.requireOwnedSources(tx, ctx, sources.filter(({ id, sha256 }) => before.get(id) !== sha256));
        }
        if (forward !== null && locked.sendAt !== null) {
          throw new ServiceError(
            "forward_not_schedulable", 409,
            "a forwarded message cannot be scheduled; cancel the schedule to forward it",
          );
        }
      }
      if (locked && await this.sendOnRecord(tx, ctx.accountId, id)) {
        throw new ServiceError(
          "send_recorded", 409,
          "this message has a send we could not confirm; resolve it before editing it",
        );
      }
      // Scope the UPDATE to the account: a cross-account id matches 0 rows. Every edit requires
      // `status = 'draft'` IN THE PREDICATE — not a prior read — because the send path flips the
      // row to `sending` in its own transaction, and a `sent` row's words are the account's record
      // of what went. A row WEARING AN APPOINTMENT is FROZEN (mail 0077): what the worker sends must
      // be exactly what the user last saw. The predicate is `send_key IS NULL`, NOT a status: the
      // worker's claim flips the row to 'draft' with the key standing, and a status-only freeze would
      // let a stale client PUT win the row lock ahead of the reservation. The key covers every phase
      // of an appointment's life; an ordinary draft never carries one. Cancel → edit → schedule again
      // re-mints the key, so "an edited message sends only its final content" is structural.
      // Words that do not change keep saying whose they are.
      const content = locked && { ...locked, ...set } as typeof locked;
      if (content && draftContentRevision(content) !== draftContentRevision(locked)) {
        set.savedBy = opts.receiptKey !== undefined
          ? draftSavedAs(content, draftSavedBy(draftSaveReceipt(opts.receiptKey))) : null;
      } else if (content && locked.sendError === null && content.threadId === locked.threadId && content.sendFiles === locked.sendFiles) {
        // Nor is a save that changes nothing somebody's act on the draft: a plan made over it still stands (`ifUpdatedAt`).
        set.updatedAt = locked.updatedAt;
      }
      const updated = await tx.update(drafts).set(set)
        .where(and(
          eq(drafts.id, id), eq(drafts.accountId, ctx.accountId),
          eq(drafts.status, "draft"),
          isNull(drafts.sendKey),
        ))
        .returning({ id: drafts.id });
      if (updated.length === 0) {
        // Zero rows is three different refusals, and they need different answers: a row that
        // does not exist (or is another account's) is the standing 404; a row wearing an
        // appointment is refused the EDIT with the way forward named; a row past `draft` is
        // refused the mailbox MOVE â so the caller learns the identity is fixed rather than
        // that the draft vanished.
        const [row] = await tx.select({
          status: drafts.status, sendKey: drafts.sendKey, mailboxId: drafts.mailboxId,
          inReplyToMessageId: drafts.inReplyToMessageId, forwardOfMessageId: drafts.forwardOfMessageId,
          forwardParts: drafts.forwardParts,
          subject: drafts.subject, body: drafts.body, html: drafts.html, to: drafts.to, cc: drafts.cc, bcc: drafts.bcc,
        }).from(drafts)
          .where(and(eq(drafts.id, id), eq(drafts.accountId, ctx.accountId))).limit(1);
        if (row && (row.status === "scheduled" || row.sendKey !== null)) {
          throw new ServiceError(
            "conflict", 409,
            "this message is scheduled to send; cancel the schedule to edit it",
          );
        }
        /* A SENT ROW TAKES ONLY ITS OWN WORDS BACK. A client replaying a confirmed send after a
           kill restates exactly what went, and refusing that would turn a delivered message into
           a "not sent" on every older build; any other content is refused and nothing is written.
           A save that states its version is a current editor's, never that replay: refused too. */
        if (row && row.status === "sent") {
          if (opts.ifContentRevision === undefined
            && draftContentRevision({ ...row, ...set } as typeof row) === draftContentRevision(row)) return { draft: await draftAsWritten(ctx, tx, id), seq: null };
          throw new ServiceError(
            "draft_sent", 409,
            "this message has already been sent; its words cannot be changed",
          );
        }
        if (row && (row.status === "sending" || row.status === "unverified")) {
          throw new ServiceError(
            "send_recorded", 409,
            "this message has a send on record; resolve it before editing it",
          );
        }
        if (row && movesMailbox) {
          throw new ServiceError(
            "conflict", 409,
            `the sending mailbox cannot change once a draft is '${row.status}'`,
          );
        }
        throw new ServiceError("not_found", 404, "draft not found");
      }
      await keepDraftFiles(tx, ctx.accountId, id, ctx.now());
      // The patch is what establishes the reference; a patch that does not mention the reply
      // target leaves whatever the row already named, which every client holding this draft
      // already knows about.
      const seq = await this.recordDraftChange(
        tx, ctx.accountId, id, "update", patch.inReplyToMessageId ?? patch.forwardOfMessageId ?? null,
      );
      const draft = await draftAsWritten(ctx, tx, id);
      /* THE RECEIPT OF A SAVE, as a create leaves one: the draft it wrote, and the version it left. A client
         whose answer was lost asks by the key ({@link draftSaveReceipt}); matching words would prove nothing. */
      if (opts.receiptKey !== undefined && opts.ifContentRevision !== undefined) {
        await claimIdempotencyKey(tx, {
          accountId: ctx.accountId, key: draftSaveReceipt(opts.receiptKey), requestHash: draft.contentRevision!, responseStatus: 200,
          responseJson: { id, status: "draft", contentRevision: draft.contentRevision, updatedAt: draft.updatedAt }, seq: Number(seq), now: ctx.now(),
        });
      }
      return { draft, seq: Number(seq) };
    });
  }

  /**
   * A person answers for a send this server could not confirm, or for one that never answered at
   * all. `finalizeUnverified` leaves the draft at `unverified` ("check your Sent folder") and a
   * died-mid-flight attempt leaves it at `sending` for ever — two questions with nowhere to put
   * the answer, because both rows were frozen on STATUS. One transaction; lock order draft THEN
   * its sends. `arrived` → ledger and draft `sent`, row kept. `not_arrived` → ledger `failed`,
   * draft ordinary again with its text; the next Send mints a fresh key, which is the retry.
   * Neither touches the IMAP mailbox: the mailbox is the master.
   */

  /**
   * THE ONE THING A PERSON MAY NOT ANSWER FOR is a send that may still be running: marking a live
   * attempt `failed` frees the row for a second delivery of mail already on the wire. A `pending`
   * attempt younger than {@link SEND_STALE_AFTER_MS} is refused by name, writing nothing.
   */

  /**
   * Every write is a compare-and-swap, so a repeat is the asked-for state and the other outcome
   * arriving second cannot reopen the first. With no OPEN attempt left the LEDGER names the state
   * and not the person — a recorded `sent` is a fact, and a verb must never overwrite one.
   */
  async resolve(ctx: ServiceContext, id: string, outcome: SendResolution, ifUpdatedAt?: string): Promise<DraftMutation> {
    if (outcome !== "arrived" && outcome !== "not_arrived") {
      throw new ServiceError(
        "validation_failed", 400, "outcome must be 'arrived' or 'not_arrived'",
      );
    }
    const now = ctx.now();
    let line: { sendId: string | null; status: string | null } = { sendId: null, status: null };
    const resolved = await withAccountTx(ctx, async (tx) => {
      // The draft first — see the header: this is the row a concurrent reservation takes
      // `FOR KEY SHARE` on, and `FOR UPDATE` is the mode that conflicts with it.
      const [row] = await dialect(ctx.db).forUpdate(tx.select({ status: drafts.status, updatedAt: drafts.updatedAt }).from(drafts)
        .where(and(eq(drafts.id, id), eq(drafts.accountId, ctx.accountId)))
        .limit(1));
      if (!row) throw new ServiceError("not_found", 404, "draft not found");
      const publish = async (): Promise<DraftMutation> => {
        const seq = await recordChange(tx, {
          accountId: ctx.accountId, entityType: "draft", entityId: id, op: "update", meta: null,
        });
        return { draft: await draftAsWritten(ctx, tx, id), seq: Number(seq) };
      };

      // A delayed answer must not settle a newer attempt. If already resolved, return the current row.
      if (ifUpdatedAt !== undefined && row.updatedAt.getTime() !== Date.parse(ifUpdatedAt)) {
        if (row.status === "draft" || row.status === "sent") return publish();
        throw new ServiceError("draft_changed", 409, "the held draft changed before it could be resolved");
      }

      // EVERY attempt whose outcome is still open — not one of them. Read AFTER the draft lock,
      // so a concurrent `reserve` is either seen here or blocked until this commits.
      const open = await tx.select({ status: outboundSends.status, createdAt: outboundSends.createdAt })
        .from(outboundSends)
        .where(and(
          eq(outboundSends.draftId, id),
          eq(outboundSends.accountId, ctx.accountId),
          inArray(outboundSends.status, [...SEND_ON_RECORD_STATUSES]),
        ));

      if (open.some((a) => a.status === "pending"
        && now.getTime() - a.createdAt.getTime() < SEND_STALE_AFTER_MS)) {
        throw new ServiceError(
          "send_still_running", 409,
          "this send may still be running; it can be answered once it has stopped",
        );
      }

      const ledgerStatus = outcome === "arrived" ? "sent" : "failed";
      const settled = open.length === 0 ? [] : await tx.update(outboundSends)
        .set({ status: ledgerStatus, resolvedBy: "person", resolvedAt: now })
        .where(and(
          eq(outboundSends.draftId, id),
          eq(outboundSends.accountId, ctx.accountId),
          // THE COMPARE-AND-SWAP, by the DRAFT and not by a row id: this is the predicate the
          // `unverified`-only version used, widened. Re-asserted here because the reconcile pass
          // can finish a row without the draft lock, between the read above and this write.
          inArray(outboundSends.status, [...SEND_ON_RECORD_STATUSES]),
        ))
        .returning({ id: outboundSends.id });

      /**
       * WHICH STATE THE DRAFT IS RESOLVED TO. The person decides only when their answer moved an
       * open attempt. Otherwise the ledger decides: a terminal `sent` attempt means the message
       * went, whatever was pressed — the draft is freed from `sending`/`unverified` either way,
       * which is the whole point of the verb, but never into a state the record contradicts.
       */
      let named: "sent" | "draft";
      if (settled.length > 0) {
        named = outcome === "arrived" ? "sent" : "draft";
      } else {
        const [delivered] = await tx.select({ id: outboundSends.id }).from(outboundSends)
          .where(and(
            eq(outboundSends.draftId, id),
            eq(outboundSends.accountId, ctx.accountId),
            eq(outboundSends.status, "sent"),
          ))
          .limit(1);
        named = delivered === undefined ? "draft" : "sent";
      }

      const freed = await tx.update(drafts)
        .set({
          status: named,
          ...(named === "sent" ? { replyAlternate: null } : {}),
          // An appointment's failure sentence does not survive a resolution: it was about a
          // scheduled send that is now definitively over, and leaving it would put a stale
          // explanation on a row that has just become an ordinary draft.
          sendError: null,
          sendAt: null,
          sendKey: null,
          updatedAt: now,
        })
        .where(and(
          eq(drafts.id, id), eq(drafts.accountId, ctx.accountId),
          // The draft's OWN compare-and-swap — `finalizeSent`'s rule. A row somebody has already
          // recovered by hand must not be dragged back out of the state it is in.
          inArray(drafts.status, [...HELD_DRAFT_STATUSES]),
        ))
        .returning({ id: drafts.id });
      if (named === "sent" && freed.length > 0) await endDraftFiles(tx, ctx.accountId, [id], now);

      line = { sendId: settled[0]?.id ?? null, status: freed.length > 0 ? named : null };

      // The `change_log` row is emitted whether or not this call was the one that moved the row:
      // the caller is entitled to a seq it can drain against (`ScheduleService.cancel`'s
      // idempotent arm does exactly this).
      return publish();
    });

    /**
     * The ending, recorded where the machine's endings are. `state` tells an operator whether
     * this call was the one that freed the row or found it already answered — without it a log
     * full of `send_resolved` cannot distinguish a stuck row from a double-tap.
     */
    resolveLog.info("send_resolved", {
      draftId: id,
      accountId: ctx.accountId,
      sendId: line.sendId ?? undefined,
      outcome,
      status: line.status ?? undefined,
      state: line.status === null ? "already" : "moved",
    });

    return resolved;
  }

  async remove(
    ctx: ServiceContext,
    id: string,
    /** `undoFiles`: the digest of the files the person saw; the whole ones then wait for an Undo instead of ending. */
    { ifContentRevision, ifUpdatedAt, undoFiles }: { ifContentRevision?: string; ifUpdatedAt?: number; undoFiles?: string } = {},
  ): Promise<{ seq: number }> {
    const seq = await withAccountTx(ctx, async (tx) => {
      /**
       * ONLY A SEND STILL RUNNING HOLDS THE DRAFT. `pending` may be on the wire and is refused by
       * name. `unverified` used to be refused too ("resolve it first"), and a person who did not
       * understand the question pressed Discard on one reply for weeks: the row goes, and the ledger
       * keeps the attempt with `resolved_by = 'discard'` so a same-key replay is refused as
       * discarded. Nothing cascades (`draft_id` is `ON DELETE SET NULL`). The row is locked FIRST —
       * only `FOR UPDATE` conflicts with `reserve`'s `FOR KEY SHARE`; an appointment is refused
       * below with the way forward.
       */
      const [held] = await dialect(ctx.db).forUpdate(
        tx.select().from(drafts)
          .where(and(eq(drafts.id, id), eq(drafts.accountId, ctx.accountId)))
          .limit(1));
      if (held && (
        (ifContentRevision !== undefined && draftContentRevision(held) !== ifContentRevision) ||
        (ifUpdatedAt !== undefined && held.updatedAt.getTime() !== ifUpdatedAt)
      )) {
        throw new ServiceError("draft_changed", 409, "this draft changed and was kept");
      }
      // The revision covers the words alone. A file that joined or left since is a change of the letter too.
      if (held && undoFiles !== undefined && digestOf(await livingDraftFileIds(tx, ctx.accountId, held.id, ctx.now())) !== undoFiles) {
        throw new ServiceError("draft_changed", 409, "this draft changed and was kept");
      }
      if (held && held.status !== "scheduled" && held.sendKey === null) {
        const open = await tx.select({ id: outboundSends.id, status: outboundSends.status }).from(outboundSends)
          .where(and(
            eq(outboundSends.draftId, id),
            eq(outboundSends.accountId, ctx.accountId),
            inArray(outboundSends.status, [...SEND_ON_RECORD_STATUSES]),
          ));
        if (open.some((a) => a.status === "pending")) {
          throw new ServiceError(
            "send_recorded", 409,
            "this message is still being sent, or its send is still being confirmed; try again in a few minutes",
          );
        }
        if (open.length > 0) {
          await tx.update(outboundSends)
            .set({ resolvedBy: "discard", resolvedAt: ctx.now() })
            .where(and(
              eq(outboundSends.draftId, id),
              eq(outboundSends.accountId, ctx.accountId),
              eq(outboundSends.status, "unverified"),
              isNull(outboundSends.resolvedBy),
            ));
        }
      }
      const bcc = held?.bcc as unknown[] | undefined;
      if (held?.status === "sent" && held.sendKey === null && bcc?.length) {
        // Older completed sends still read their Bcc from this draft until it is removed.
        await tx.update(outboundSends).set({ sentBcc: { mailboxId: held.mailboxId, recipients: bcc } })
          .where(and(
            eq(outboundSends.draftId, id), eq(outboundSends.accountId, ctx.accountId),
            eq(outboundSends.status, "sent"), isNull(outboundSends.sentBcc),
          ));
      }
      // A row WEARING AN APPOINTMENT refuses the delete with the way forward named, exactly as
      // `update` refuses the edit: cancel first. The predicate is `send_key IS NULL` for
      // `update`'s reason â the claim window ('draft', key standing) is precisely when a
      // DELETE that wins the row lock lands ahead of the reservation and destroys the record
      // of a send that is happening anyway. Cancel is the verb that is race-safe by
      // construction.
      const deleted = await tx.delete(drafts)
        .where(and(
          eq(drafts.id, id), eq(drafts.accountId, ctx.accountId),
          ne(drafts.status, "scheduled"),
          isNull(drafts.sendKey),
        ))
        .returning({ id: drafts.id });
      if (deleted.length === 0) {
        const [row] = await tx.select({ status: drafts.status, sendKey: drafts.sendKey }).from(drafts)
          .where(and(eq(drafts.id, id), eq(drafts.accountId, ctx.accountId))).limit(1);
        if (row && (row.status === "scheduled" || row.sendKey !== null)) {
          throw new ServiceError(
            "conflict", 409,
            "this message is scheduled to send; cancel the schedule to discard it",
          );
        }
        throw new ServiceError("not_found", 404, "draft not found");
      }
      if (undoFiles !== undefined && held?.status === "draft") await parkDraftFiles(tx, ctx.accountId, held.id, held.mailboxId, ctx.now());
      else await endDraftFiles(tx, ctx.accountId, [id], ctx.now());
      return recordChange(tx, {
        accountId: ctx.accountId, entityType: "draft", entityId: id, op: "delete", meta: null,
      });
    });
    return { seq: Number(seq) };
  }

  /**
   * The mailbox must exist, belong to the caller's account — AND still be connected. Ownership
   * alone let a draft be composed against a mailbox that can never send it; refusing at compose
   * means the user finds out while the text is still in front of them (`SendService.reserve`
   * holds the refusal that matters). `'error'` is DELIBERATELY ALLOWED: it is the sync worker's
   * word about IMAP, and SMTP is a separate transport — a mailbox that cannot be read may still
   * send. The same reasoning excludes `sync_blocked_reason`. Only `'disabled'` — the state a
   * human or a billing/lease decision put the row in — refuses.
   */
  async validMailbox(ctx: ServiceContext, v: unknown): Promise<string> {
    if (typeof v !== "string" || v.length === 0) {
      throw new ServiceError("validation_failed", 400, "mailboxId is required");
    }
    const [mb] = await ctx.db.select({ id: mailboxes.id, status: mailboxes.status }).from(mailboxes)
      .where(and(eq(mailboxes.id, v), eq(mailboxes.accountId, ctx.accountId))).limit(1);
    if (!mb) throw new ServiceError("validation_failed", 400, "mailboxId does not belong to this account");
    if (mb.status === "disabled") {
      throw new ServiceError(
        "validation_failed", 400,
        "This mailbox is disconnected and cannot send. Reconnect it, or pick another sender.",
      );
    }
    return mb.id;
  }

  /**
   * The rich body, sanitized, with its text/plain alternative derived from what survived. Returns
   * `null` when the request carries no html — the plain-text path, byte-exact. The server DERIVES
   * `body`: a `multipart/alternative` promises its two parts say the same thing, and deriving one
   * from the other makes that structural — no request can express a disagreement. A `body` sent
   * ALONGSIDE html is a 400, never quietly overwritten. Sanitize, then measure, then derive: the
   * cap applies to what will be STORED, and the text half comes last, from the sanitized markup,
   * so nothing the sanitizer removed can reappear as words.
   */
  private richBody(html: unknown, body: unknown): { html: string; text: string } | null {
    if (html === undefined || html === null) return null;
    if (typeof html !== "string") {
      throw new ServiceError("validation_failed", 400, "html must be a string or null");
    }
    const prepared = serializeDraftBody(html);
    // An edited quote sends both fields so an older server rejects the write instead of flattening it.
    // The plain part still comes exclusively from the sanitized HTML.
    if (body !== undefined && !(typeof body === "string" && hasEditedQuotedHistory(prepared.html))) {
      throw new ServiceError(
        "validation_failed", 400,
        "body is derived from html on the server; send one or the other, not both",
      );
    }
    return prepared;
  }

  private requireRichBodySize(html: string): void {
    const size = htmlByteLength(html);
    if (size > DRAFT_HTML_CAP_BYTES) {
      // Refused HERE so the constraint never has to. `drafts_html_cap` is the tripwire behind
      // this line â see `0037_draft_html.sql` â and a 413 with a number in it is a sentence a
      // person can act on, where a constraint violation is a 500 they cannot.
      throw new ServiceError(
        "draft_too_large", 413,
        `this message is ${size} bytes of formatted text; the limit is ${DRAFT_HTML_CAP_BYTES}`,
      );
    }
  }

  private async removeUnavailableHistory(
    tx: Tx, accountId: string, rich: { html: string | null; text: string } | null,
    alternate: DraftReplyAlternate | null | undefined,
  ) {
    const unavailable = await unavailableDraftQuoteSources(tx, accountId, [rich?.html, alternate?.html]);
    if (unavailable.length === 0) return { rich, alternate };
    const clean = (body: { html: string | null; text: string }) => {
      const result = withoutErasedDraftHistory(body, unavailable);
      return result === body || !result.html ? result : serializeDraftBody(result.html);
    };
    const other = alternate ? clean(alternate) : null;
    return {
      rich: rich ? clean(rich) : rich,
      alternate: alternate && other && other !== alternate
        ? { ...other, html: other.html ?? "", shown: alternate.shown } : alternate,
    };
  }

  /**
   * Refuse a plain-only edit of a draft that currently holds html.
   *
   * A separate read rather than a predicate on the UPDATE, because the two outcomes need
   * different answers: a row that does not exist is the existing 404 (which the UPDATE below
   * still produces), and a row that exists but is rich is a 400 explaining what to send instead.
   * A `WHERE html IS NULL` added to the update would collapse both into "not found".
   */
  /**
   * The reply target is the account's OWN message, or a 404. `drafts.in_reply_to_message_id`
   * carries a foreign key and nothing checked whose message it was. The unchecked edge is not
   * primarily disclosure (the id is stored, not dereferenced) but a WRITE into another account's
   * referential graph: the FK restricts, so a stranger's draft row pointing at a victim's message
   * makes deleting that message fail — and account erasure deletes messages: one stranger's row
   * can hold an erasure open, invisibly. Knowing an id is a precondition, not a defence —
   * isolation must be structural. A key-share read, so the FK check cannot race a concurrent
   * delete.
   */
  private async requireOwnedReplyTarget(
    tx: Tx, ctx: ServiceContext, messageId: string | null, missing = "reply target not found",
  ): Promise<void> {
    if (!messageId) return;
    const m = await dialect(ctx.db).forUpdate(
      tx.select({ id: messages.id }).from(messages)
        .innerJoin(mailboxes, and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, ctx.accountId)))
        .where(and(eq(messages.id, messageId), eq(messages.accountId, ctx.accountId), isNull(mailboxes.erasedAt)))
        .limit(1),
      { mode: "key share" });
    if (m.length === 0) throw new ServiceError("not_found", 404, missing);
  }

  /** A draft answers one message or forwards one (`drafts_reply_xor_forward`), refused by name. */
  private refuseReplyAndForward(reply: string | null, forward: string | null): void {
    if (reply !== null && forward !== null) {
      throw new ServiceError(
        "validation_failed", 400,
        "a draft either answers a message or forwards one, not both",
      );
    }
  }

  private validString(v: unknown, field: string): string {
    if (v === undefined) return "";
    if (typeof v !== "string") throw new ServiceError("validation_failed", 400, `${field} must be a string`);
    return v;
  }

  /**
   * The PLAIN body, type-checked and bounded. Its own validator for {@link validSubject}'s reason:
   * the shared {@link validString} bounds nothing, so this column was the one size-proportional
   * field on the route with no ceiling of its own. {@link DRAFT_BODY_MAX_BYTES} is the rich half's
   * number, so the two formats agree; the rich arm never reaches here, its `body` being derived
   * from html already held to that ceiling. `draft_too_large`/413 is the class the rich half
   * already answers with — two codes for one fact would be a distinction buying nothing.
   */
  private validBody(v: unknown): string {
    const body = this.validString(v, "body");
    if (draftBodyOverCeiling(body)) {
      throw new ServiceError(
        "draft_too_large", 413,
        `this message is ${utf8ByteLength(body)} bytes of text; the limit is ${DRAFT_BODY_MAX_BYTES}`,
      );
    }
    return body;
  }

  /**
   * The subject, type-checked and bounded — its own validator: the ceiling was briefly inside the
   * shared {@link validString}, and `body` goes through that too, so a plain-text draft with a
   * long body was refused about a limit that has nothing to do with it while a rich draft of the
   * same length passed. A bound that depends on the format the user chose is not a bound. The
   * plain body has its own too ({@link validBody}), and it is the rich half's number — markup is
   * where a megabyte hides, but a plain body with no ceiling was the same megabyte through a
   * wider door.
   */
  private validSubject(v: unknown): string {
    const subject = this.validString(v, "subject");
    if (subject.length > DRAFT_SUBJECT_MAX_CHARS) {
      throw new ServiceError(
        "validation_failed", 400,
        `subject is ${subject.length} characters; the limit is ${DRAFT_SUBJECT_MAX_CHARS}`,
      );
    }
    return subject;
  }

  /**
   * One recipient list, validated for SHAPE and for LENGTH. The shape half is original; the
   * length half was missing, and the sink made that matter: `SendService.reserve` hands
   * `to`/`cc`/`bcc` to Nodemailer entry by entry, so the number of SMTP `RCPT TO` commands one
   * send issues was whatever the request contained — three unbounded arrays, stored on a `PUT`
   * that costs nothing and replayed by every send. {@link DRAFT_MAX_RECIPIENTS} is per FIELD
   * because this function sees one field; the per-message total is `SEND_MAX_RECIPIENTS`, checked
   * where all three are in hand and become network commands.
   */
  /**
   * The recipient ceiling is a TOTAL over the request, not three per-field ones. {@link
   * DRAFT_MAX_RECIPIENTS} is {@link SEND_MAX_RECIPIENTS} so Reply All cannot compose a draft this
   * service refuses — but per FIELD that is 1 500 entries, measured at 4 832 016 wire bytes
   * against a door the slice exists to keep small. A total gives nothing up: 500 is a ceiling on
   * the MESSAGE, counted as `reserve` counts it; Reply All splits one audience across two fields,
   * never 500 in each. Not closed, said plainly: accumulation past 500 across several patches —
   * deliberate, because `reserve` totals all three where they become RCPT TO commands. The door's
   * question is how big one BODY may be.
   */
  private boundRecipientTotal(fields: ReadonlyArray<EmailAddress[] | undefined>): void {
    let total = 0;
    for (const f of fields) total += f?.length ?? 0;
    if (total > DRAFT_MAX_RECIPIENTS) {
      throw new ServiceError(
        "payload_too_large", 413,
        `this request names ${total} recipients across to, cc and bcc; the limit is ${DRAFT_MAX_RECIPIENTS}`,
      );
    }
  }

  private validAddresses(v: unknown, field: string): EmailAddress[] {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) throw new ServiceError("validation_failed", 400, `${field} must be an array`);
    if (v.length > DRAFT_MAX_RECIPIENTS) {
      // 413 with the number, matching the html cap's refusal one method up: a sentence a person
      // can act on ("split this into two messages"), never a silently truncated recipient list.
      throw new ServiceError(
        "payload_too_large", 413,
        `${field} names ${v.length} recipients; the limit is ${DRAFT_MAX_RECIPIENTS} per field`,
      );
    }
    for (const a of v) {
      if (typeof a !== "object" || a === null || typeof (a as EmailAddress).address !== "string") {
        throw new ServiceError("validation_failed", 400, `${field} entries must be { name?, address }`);
      }
      // And each ENTRY is bounded, not just the list. The count was the obvious half; the entries
      // were unbounded strings, so `DRAFT_MAX_RECIPIENTS` bounded the megabytes only in the sense
      // that 100 of them is not 101. The address ceiling is not ours: RFC 5321 §4.5.3.1 caps the
      // complete FORWARD PATH at 256 octets including the brackets, so a usable mailbox is 254 —
      // the familiar 320 is the sum of component maxima that cannot all be met at once. Anything
      // longer is not an address a transport will deliver. The display name is the product's own
      // limit: generous for any real name, small enough that a hundred of them is a header, not a
      // payload.
      const entry = a as EmailAddress;
      if (entry.address.length > RECIPIENT_ADDRESS_MAX_CHARS) {
        throw new ServiceError(
          "validation_failed", 400,
          `a ${field} address is ${entry.address.length} characters; the limit is ${RECIPIENT_ADDRESS_MAX_CHARS}`,
        );
      }
      if (typeof entry.name === "string" && entry.name.length > RECIPIENT_NAME_MAX_CHARS) {
        throw new ServiceError(
          "validation_failed", 400,
          `a ${field} display name is ${entry.name.length} characters; the limit is ${RECIPIENT_NAME_MAX_CHARS}`,
        );
      }
    }
    return v as EmailAddress[];
  }
}

export const draftsService = new DraftsService();
