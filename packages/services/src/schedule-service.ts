import type { EmailAddress, ScheduledFilesPage } from "@ohmail/wire";
import { createHash, randomUUID } from "node:crypto";
import { dialect, type Dialect } from "@trafficflow/db/dialect";
import { and, eq, ne, sql } from "drizzle-orm";
import {
  assertOrganizerRole, claimIdempotencyKey, drafts, IDEMPOTENCY_TTL_MS, mailboxes, readIdempotencyKey,
  recordChange, scheduledSendFiles, type LedgerTx, type Tx,
} from "@trafficflow/db";
import { bridgeTx, withAccountTx, type ServiceContext } from "./context.js";
import { ServiceError } from "./errors.js";
import { SEND_MAX_ATTACHMENT_PARTS } from "@trafficflow/core/attachment-limits";
import { draftForwardSourceTuples } from "@trafficflow/core/outbound-text";
import { draftContentRevision, requireDraftContentRevision, requireSenderName, scheduleRevision, sendClockFor, sendNameFor, type SenderClock } from "./draft-revision.js";
import { instantRefusal, readInstant } from "./instant.js";
import { draftAsWritten, type DraftMutation } from "./drafts-service.js";
import {
  dropScheduledFiles, scheduledFileRows, scheduledFilesPage, sealedFileRows, SCHEDULED_FILES_PLAIN,
  SCHEDULED_FILES_QUOTA_LOCK_CLASS,
  type ScheduledFile, type ScheduledFilesKeeping, type SealedFileRow,
} from "./scheduled-send-files.js";
import {
  draftFilesChanged, namedDraftFiles, refuseUncarried, type CarriedFile, type DraftFilesSeen, type DraftFileSource, type HeldDraftFile,
} from "./draft-files-of-letter.js";
import { fenceErasedScope } from "./erasure-fence.js";
import { forwardAttachmentsUnavailable, requireDraftForwardAttachments } from "./forward-draft-sources.js";
import {
  dedupeStagedIds, effectiveAttachmentCap, sendSurfaceFor, type StagedAttachmentSource,
} from "./send-service.js";

const asTx = (ctx: ServiceContext): Tx => bridgeTx(ctx.db);

/**
 * HOW FAR AHEAD AN APPOINTMENT MAY BE — one year.
 *
 * Not a product promise ("we hold mail for a year") but a sanity ceiling on the input: a
 * mistyped year would otherwise park a message for a decade with every surface saying it will
 * send, and "this will really leave at that time" is a claim the product should only make over
 * horizons it can plausibly stand behind. A year is comfortably past every preset and every
 * deliberate use ("Monday morning", "after the holidays") while keeping the claim honest.
 */
export const SCHEDULE_MAX_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;
/** Stored on a reply whose planned time passed before the server had it. */
export const REPLY_TIME_PASSED_SENTENCE = "That time has passed. Pick a future time.";

/** Stand-down takes the mailbox before the draft. Hold it here through the organizer check. */
async function lockScheduleMailbox(tx: Tx, d: Dialect, accountId: string, mailboxId: string) {
  const [mb] = await d.forUpdate(tx.select({
    status: mailboxes.status, smtpMaxSizeBytes: mailboxes.smtpMaxSizeBytes, displayName: mailboxes.displayName,
  }).from(mailboxes).where(and(eq(mailboxes.accountId, accountId), eq(mailboxes.id, mailboxId))).limit(1),
  { mode: "share" });
  return mb;
}

/** A press repeated after its line went stands only over the draft as it left it: planned, cancelled or changed since, the newer act stands. */
function refuseTouched(d: Pick<typeof drafts.$inferSelect, "updatedAt"> | undefined, ifUpdatedAt: string | undefined): void {
  if (d && ifUpdatedAt !== undefined && d.updatedAt.getTime() !== Date.parse(ifUpdatedAt)) {
    throw new ServiceError("draft_changed", 409, "this draft was changed since; it was not scheduled again");
  }
}

/** The draft-state refusals every schedule makes, in their order. */
function refuseUnschedulable(d: typeof drafts.$inferSelect, ifContentRevision: string | undefined): void {
  // A row PAST the appointment lifecycle cannot be (re-)scheduled: `sending`/`sent`/
  // `unverified` are the ordinary send-path refusals, and a 'draft' row still carrying
  // `send_at` is the worker's CLAIM WINDOW — the send is happening right now, and minting a
  // second appointment (with a second key) over it would be a second delivery.
  if (d.status === "draft" && d.sendAt !== null) {
    throw new ServiceError("conflict", 409, "this message is already being sent");
  }
  if (d.status !== "draft" && d.status !== "scheduled") {
    throw new ServiceError("conflict", 409, `draft cannot be scheduled from status '${d.status}'`);
  }
  requireDraftContentRevision(d, ifContentRevision);
  // A FORWARD IS NOT AN APPOINTMENT: the pass sends with no reader clock and cannot
  // stream the original's attachments, so the appointment would leave without what it forwards.
  if (d.forwardOfMessageId !== null) {
    throw new ServiceError(
      "forward_not_schedulable", 409,
      "a forwarded message cannot be scheduled; send it now",
    );
  }

  // The same two preconditions a send press has, refused while the user is still looking at
  // the message rather than at send time by a worker they cannot see. Both are re-checked
  // authoritatively by `SendService.reserve` when the appointment comes due.
  const recipients =
    ((d.to as EmailAddress[]) ?? []).length +
    ((d.cc as EmailAddress[]) ?? []).length +
    ((d.bcc as EmailAddress[]) ?? []).length;
  if (recipients === 0) {
    throw new ServiceError("validation_failed", 400, "draft has no recipients");
  }
}

function refuseDisabled(mb: { status: string } | undefined): void {
  if (mb?.status === "disabled") {
    throw new ServiceError(
      "mailbox_disabled", 409,
      "This mailbox is disconnected and cannot send. Reconnect it, or pick another sender.",
    );
  }
}

/** The names a letter's own files go under. The originals it forwards stand first, and the draft names those itself. */
const pickedNames = (
  sources: readonly unknown[] | null, files: readonly { filename: string }[],
): string[] => files.slice(sources?.length ?? 0).map(({ filename }) => filename);

const DAY_MS = 24 * 60 * 60 * 1000;

/** What a server holds for an account's other scheduled letters: bytes and files, piece 0 of each. */
async function keptElsewhere(tx: Tx, accountId: string, draftId: string): Promise<{ bytes: number; files: number }> {
  const [row] = await tx.select({
    bytes: sql<string | number>`coalesce(sum(${scheduledSendFiles.sizeBytes}), 0)`,
    files: sql<string | number>`count(*)`,
  }).from(scheduledSendFiles)
    .where(and(
      eq(scheduledSendFiles.accountId, accountId), eq(scheduledSendFiles.seq, 0),
      ne(scheduledSendFiles.draftId, draftId),
    ));
  return { bytes: Number(row?.bytes ?? 0), files: Number(row?.files ?? 0) };
}

/** 429 past the account's quota; not retryable, since only an ending appointment frees it. */
async function refuseOverQuota(
  tx: Tx, accountId: string, draftId: string, adds: { bytes: number; files: number },
  quota: { maxBytes: number; maxFiles: number },
): Promise<void> {
  const held = await keptElsewhere(tx, accountId, draftId);
  if (held.bytes + adds.bytes > quota.maxBytes || held.files + adds.files > quota.maxFiles) {
    throw new ServiceError(
      "schedule_files_quota", 429,
      "Your scheduled messages already hold as many files as can be kept. Send one of them now, or cancel one, and schedule this again.",
      { maxBytes: quota.maxBytes, maxFiles: quota.maxFiles },
      false,
    );
  }
}

/**
 * ScheduleService — SEND LATER's two verbs (`POST` / `DELETE /drafts/:id/schedule`). A scheduled
 * send is a DRAFT WITH AN APPOINTMENT: `send_at` + `status = 'scheduled'` + a `send_key` minted
 * NOW; the pass claims due rows and runs the ordinary `SendService.send` with that key. THE KEY
 * IS MINTED AT SCHEDULE TIME — the crash-safety hinge: a retry MUST present the SAME
 * Idempotency-Key or `reserve` delivers twice; a key persisted before any attempt is what the
 * retry finds. WHILE SCHEDULED THE DRAFT IS FROZEN (`update`/`remove` 409), so the worker sends
 * what the user last saw. CANCEL IS RACE-SAFE on the row lock: cancel first ⇒ never leaves; claim
 * first ⇒ 409 "already being sent" (`send-later-claim-race.pg.test.ts` pins both).
 */
export class ScheduleService {
  private receiptKey(id: string, raw: unknown, press?: string): string | undefined {
    if (!press || typeof raw !== "string") return undefined;
    const time = readInstant(raw);
    if (!time.ok) return undefined;
    const tuple = JSON.stringify([id.toLowerCase(), time.at.getTime(), press]);
    return `schedule:${createHash("sha256").update(tuple).digest("hex")}`;
  }

  private async recorded(ctx: ServiceContext, tx: Tx, id: string, key?: string): Promise<number | null> {
    if (!key) return null;
    const row = await readIdempotencyKey(tx, ctx.accountId, key, ctx.now());
    if (!row) return null;
    if (row.erasedAt || row.seq === null || (row.responseJson as { scheduledDraft?: unknown } | null)?.scheduledDraft !== id.toLowerCase()) {
      throw new ServiceError("conflict", 409, "this scheduling receipt is unavailable");
    }
    return row.seq;
  }

  async wasScheduled(ctx: ServiceContext, id: string, raw: string, press: string): Promise<boolean> {
    return await this.recorded(ctx, asTx(ctx), id, this.receiptKey(id, raw, press)) !== null;
  }

  private async finishSchedule(
    ctx: ServiceContext, tx: LedgerTx, id: string, mailboxId: string, sendAt: Date, key: string | undefined,
  ): Promise<DraftMutation> {
    const seq = await recordChange(tx, {
      accountId: ctx.accountId, entityType: "draft", entityId: id, op: "update", meta: null,
    });
    if (key) {
      const now = ctx.now();
      const claimed = await claimIdempotencyKey(tx, {
        accountId: ctx.accountId, key, requestHash: key.slice("schedule:".length), responseStatus: 200,
        responseJson: { scheduledDraft: id.toLowerCase(), mailboxId }, seq: Number(seq), now,
        ttlMs: sendAt.getTime() + IDEMPOTENCY_TTL_MS - now.getTime(),
      });
      if (!claimed) throw new ServiceError("conflict", 409, "this scheduling press was already recorded");
    }
    return this.finish(ctx, tx, id, seq);
  }

  /**
   * `POST /drafts/:id/schedule` — put an appointment on a draft (or move an existing one). With
   * `withFiles` (`POST /drafts/:id/schedule-with-files`) the appointment keeps its files until it
   * ends, as the host keeps them (`keeping`, plain when absent: `scheduled-send-files.ts`); a plain
   * schedule keeps none.
   */
  async schedule(
    ctx: ServiceContext, draftId: string, sendAtRaw: unknown,
    withFiles?: {
      files?: readonly ScheduledFile[];
      /** Upload tickets, copied into the appointment at the press so it never needs them again. */
      staged?: { ids: readonly string[]; source: StagedAttachmentSource };
      /** Where the draft's own files come from; copied into the appointment like the rest, while the draft keeps its own. */
      draftFiles?: DraftFileSource;
      surfaceMaxTotalBytes?: number | null;
      keeping?: ScheduledFilesKeeping;
    },
    ifContentRevision?: string,
    press?: string,
    /** The draft's files on the server as the press saw them, each by id and checksum, as the send compares them (`namedDraftFiles`). */
    seenFiles?: DraftFilesSeen,
    /** The sender name on screen at the press, null for none: compared now, and kept for the letter to leave under. */
    ifSenderName?: string | null,
    /** When the draft was last touched, as a repeated press knows it. */
    ifUpdatedAt?: string,
    /** The reader's clock at the press: kept for the date of the letter this one quotes, written when it leaves. */
    clock?: SenderClock,
  ): Promise<DraftMutation> {
    // Check before time and file rules, then again under the draft lock for concurrent copies.
    const key = this.receiptKey(draftId, sendAtRaw, press);
    const seq = await this.recorded(ctx, asTx(ctx), draftId, key);
    if (seq !== null) return { draft: await draftAsWritten(ctx, asTx(ctx), draftId), seq };
    if (ifUpdatedAt !== undefined) {
      const [d] = await asTx(ctx).select({ updatedAt: drafts.updatedAt }).from(drafts)
        .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId))).limit(1);
      refuseTouched(d, ifUpdatedAt);
    }
    const now = ctx.now();
    const sendAt = this.validSendAt(sendAtRaw, now);
    if (sendAt <= now) {
      const reply = press && ifContentRevision && await this.expiredReply(ctx, draftId, ifContentRevision, key);
      throw new ServiceError("validation_failed", 400, "sendAt is in the past; pick a future time", reply ? { timePassed: true } : undefined);
    }
    const keeping = withFiles?.keeping ?? SCHEDULED_FILES_PLAIN;
    if (withFiles !== undefined && keeping.atRest === "sealed") {
      return this.scheduleSealed(ctx, draftId, sendAt, withFiles, keeping, ifContentRevision, key, seenFiles, ifSenderName, ifUpdatedAt, clock);
    }
    if ((withFiles?.staged?.ids.length ?? 0) > 0) {
      // A store that keeps plain rows has no staging: refused, never scheduled without the files.
      throw new ServiceError("validation_failed", 400, "this server does not accept staged attachments");
    }
    const files = withFiles?.files ?? [];
    // The draft's own files, copied as the sealed way does: named and judged with no lock held,
    // the caps asked before a byte is read, then the bytes one file at a time.
    const own: ScheduledFile[] = [];
    const riding = (): CarriedFile[] => files.map((f) => ({
      filename: f.filename, sizeBytes: f.content.byteLength, contentSha256: createHash("sha256").update(f.content).digest("hex"),
    }));
    if (seenFiles !== undefined && seenFiles.named.length > 0) {
      const pre = asTx(ctx);
      const [target] = await pre.select().from(drafts)
        .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId))).limit(1);
      if (!target) throw new ServiceError("not_found", 404, "draft not found");
      const named = await namedDraftFiles(pre, ctx.accountId, draftId, seenFiles, ctx.now(), riding());
      if (named === null) throw draftFilesChanged();
      const source = withFiles?.draftFiles;
      if (!source) throw new ServiceError("validation_failed", 400, "this server keeps no files of drafts");
      if (files.length + named.length > SEND_MAX_ATTACHMENT_PARTS) {
        throw new ServiceError("payload_too_large", 413, `a message takes at most ${SEND_MAX_ATTACHMENT_PARTS} files`);
      }
      const [mb0] = await pre.select({ smtpMaxSizeBytes: mailboxes.smtpMaxSizeBytes })
        .from(mailboxes).where(eq(mailboxes.id, target.mailboxId)).limit(1);
      const rode = files.reduce((n, f) => n + f.content.byteLength, 0);
      const surface = effectiveAttachmentCap(withFiles?.surfaceMaxTotalBytes, mb0?.smtpMaxSizeBytes ?? null);
      if (rode > surface) {
        throw new ServiceError("payload_too_large", 413, `attachments total ${rode} bytes; the limit is ${surface}`);
      }
      // They rode no request, so only the letter's own limit holds the draft's files.
      const letter = effectiveAttachmentCap(null, mb0?.smtpMaxSizeBytes ?? null);
      const held = named.reduce((n, f) => n + f.sizeBytes, 0);
      if (rode + held > letter) {
        throw new ServiceError("payload_too_large", 413, `attachments total ${rode + held} bytes; the limit is ${letter}`);
      }
      for (const file of named) {
        own.push(await source.read(file));
      }
    }
    const letterFiles = [...files, ...own];

    const d0 = dialect(ctx.db);
    return withAccountTx(ctx, async (tx) => {
      const [target] = await tx.select({ mailboxId: drafts.mailboxId }).from(drafts)
        .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId))).limit(1);
      if (!target) throw new ServiceError("not_found", 404, "draft not found");
      if (letterFiles.length > 0) {
        await fenceErasedScope(tx, d0, { accountId: ctx.accountId, mailboxId: target.mailboxId });
      }
      const mb = await lockScheduleMailbox(tx, d0, ctx.accountId, target.mailboxId);
      // FOR UPDATE for the same reason `SendService.reserve` takes it: this read decides
      // whether an appointment may be made, and the send path flips `status` in its own
      // transaction. Locking serializes the two — schedule either waits and sees what the
      // claim committed, or wins and the claim's own predicates rule.
      const [d] = await d0.forUpdate(tx.select().from(drafts)
        .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId)))
        .limit(1));
      if (!d) throw new ServiceError("not_found", 404, "draft not found");
      if (d.mailboxId !== target.mailboxId) {
        throw new ServiceError("conflict", 409, "the sender changed while scheduling; schedule it again");
      }

      const recorded = await this.recorded(ctx, tx, draftId, key);
      if (recorded !== null) return { draft: await draftAsWritten(ctx, tx, draftId), seq: recorded };
      refuseTouched(d, ifUpdatedAt);
      refuseUnschedulable(d, ifContentRevision);
      // Under the draft's lock the set the press named is still the draft's: a file that changed
      // while the bytes were read refuses, as one that changed before the press does.
      if (seenFiles !== undefined && (await namedDraftFiles(tx, ctx.accountId, draftId, seenFiles, ctx.now(), riding())) === null) {
        throw draftFilesChanged();
      }
      refuseDisabled(mb);
      requireSenderName(mb?.displayName, ifSenderName);
      await assertOrganizerRole(tx, d0, ctx.accountId, d.mailboxId);

      // A PLAIN MOVE NEVER DROPS FILES: an appointment that carries files is moved only by a
      // schedule that carries them again; otherwise it would leave without them.
      if (withFiles === undefined && d.status === "scheduled" && d.sendFiles > 0) {
        throw new ServiceError(
          "schedule_has_files", 409,
          "this scheduled message carries files; cancel the schedule and schedule it again with them",
        );
      }
      if (seenFiles === undefined) {
        const unseen = await refuseUncarried(tx, ctx.accountId, draftId, ctx.now(), riding);
        if (unseen) throw unseen;
      }
      requireDraftForwardAttachments(d.forwardSources, letterFiles);
      // The send's own cap, at the press rather than at send time: the person is still looking.
      // The surface cap binds the files that rode the request; the letter's cap was asked above, over both.
      const total = files.reduce((n, f) => n + f.content.byteLength, 0);
      if (files.length > 0) {
        const cap = effectiveAttachmentCap(withFiles?.surfaceMaxTotalBytes, mb?.smtpMaxSizeBytes ?? null);
        if (total > cap) {
          throw new ServiceError("payload_too_large", 413, `attachments total ${total} bytes; the limit is ${cap}`);
        }
      }
      if (own.length > 0) {
        // The limit as it stands under the lock: the mailbox may have changed while the bytes were read.
        const whole = letterFiles.reduce((n, f) => n + f.content.byteLength, 0);
        const cap = effectiveAttachmentCap(null, mb?.smtpMaxSizeBytes ?? null);
        if (whole > cap) throw new ServiceError("payload_too_large", 413, `attachments total ${whole} bytes; the limit is ${cap}`);
      }
      const sendKey = randomUUID();
      // Rows exist only where an appointment had files, so a plain schedule elsewhere costs nothing.
      if (letterFiles.length > 0 || d.sendFiles > 0) await dropScheduledFiles(tx, ctx.accountId, draftId);
      for (const row of scheduledFileRows({ accountId: ctx.accountId, mailboxId: d.mailboxId, draftId, sendKey }, letterFiles)) {
        // scoped-by: the account and mailbox fenced above; d is this account's draft, locked
        await tx.insert(scheduledSendFiles).values(row);
      }

      // scoped-by: d is the draft loaded by (id, accountId) above; the organizer was just asserted
      await tx.update(drafts).set({
        status: "scheduled",
        sendAt,
        // A FRESH key per appointment — see the class header. `randomUUID` and not anything
        // derived from the time: two appointments at the same instant are still two intents.
        sendKey,
        sendName: sendNameFor(sendKey, d.mailboxId, ifSenderName),
        sendClock: sendClockFor(sendKey, clock),
        sendFiles: letterFiles.length,
        ...(letterFiles.length > 0 ? { attachmentNames: pickedNames(d.forwardSources, letterFiles) } : {}),
        // A new appointment answers an old failure; a stale sentence over a live schedule
        // would be the row contradicting itself.
        sendError: null,
        updatedAt: ctx.now(),
      }).where(eq(drafts.id, draftId));

      return this.finishSchedule(ctx, tx, draftId, d.mailboxId, sendAt, key);
    });
  }

  /**
   * SEND LATER WITH FILES ON A SERVER (mail 0180). Three steps, and no download ever happens under
   * the draft lock: everything that can refuse is asked first with no lock held (sizes by the
   * tickets' declarations); then the files are fetched one at a time, hashed and sealed as each
   * arrives; then the transaction asks everything again in the plain path's order, takes the
   * account's quota under its lock and writes the sealed rows under a fresh key. Staged files are
   * copied here, so the appointment never needs its upload tickets again.
   */
  private async scheduleSealed(
    ctx: ServiceContext, draftId: string, sendAt: Date,
    withFiles: {
      files?: readonly ScheduledFile[];
      staged?: { ids: readonly string[]; source: StagedAttachmentSource };
      draftFiles?: DraftFileSource;
      surfaceMaxTotalBytes?: number | null;
    },
    keeping: Extract<ScheduledFilesKeeping, { atRest: "sealed" }>,
    ifContentRevision: string | undefined,
    key: string | undefined,
    seenFiles: DraftFilesSeen | undefined,
    ifSenderName: string | null | undefined,
    ifUpdatedAt: string | undefined,
    clock: SenderClock | undefined,
  ): Promise<DraftMutation> {
    const d0 = dialect(ctx.db);
    const inline = withFiles.files ?? [];
    const stagedIds = dedupeStagedIds(withFiles.staged?.ids);
    const count = inline.length + stagedIds.length + (seenFiles?.named.length ?? 0);
    if (count === 0) {
      throw new ServiceError("validation_failed", 400, "attachments are required here; a letter without files is scheduled at /drafts/:id/schedule");
    }
    if (sendAt.getTime() > ctx.now().getTime() + keeping.maxAheadMs) {
      const days = Math.floor(keeping.maxAheadMs / DAY_MS);
      throw new ServiceError(
        "schedule_files_too_far", 400,
        `A message with files can be scheduled at most ${days} days ahead. Pick a closer time.`,
        { days },
      );
    }
    // The surface the bytes rode, as the send reads it: staged-only rode no request body.
    const surface = sendSurfaceFor(withFiles.surfaceMaxTotalBytes, { attachments: [...inline], stagedAttachmentIds: [...stagedIds] });
    const capFor = (smtpMaxSizeBytes: number | null | undefined): number =>
      Math.min(effectiveAttachmentCap(surface, smtpMaxSizeBytes ?? null), keeping.maxTotalBytes);
    const refuseOverCap = (total: number, cap: number): void => {
      if (total > cap) throw new ServiceError("payload_too_large", 413, `attachments total ${total} bytes; the limit is ${cap}`);
    };

    // 1 · BEFORE ANY DOWNLOAD, with no lock held.
    const pre = asTx(ctx);
    const [target] = await pre.select().from(drafts)
      .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId))).limit(1);
    if (!target) throw new ServiceError("not_found", 404, "draft not found");
    await fenceErasedScope(pre, d0, { accountId: ctx.accountId, mailboxId: target.mailboxId });
    refuseUnschedulable(target, ifContentRevision);
    const [mb0] = await pre.select({ status: mailboxes.status, smtpMaxSizeBytes: mailboxes.smtpMaxSizeBytes })
      .from(mailboxes).where(eq(mailboxes.id, target.mailboxId)).limit(1);
    refuseDisabled(mb0);
    await assertOrganizerRole(pre, d0, ctx.accountId, target.mailboxId);
    const sourceSnapshot = JSON.stringify(draftForwardSourceTuples(target.forwardSources ?? []));
    const originals = target.forwardSources?.length ?? 0;
    if (count < originals) throw forwardAttachmentsUnavailable();
    let declared = inline.reduce((n, f) => n + f.content.byteLength, 0);
    /** What rides this press itself, as it is compared with the draft's own files. */
    const rides: CarriedFile[] = inline.map((f) => ({
      filename: f.filename, sizeBytes: f.content.byteLength, contentSha256: createHash("sha256").update(f.content).digest("hex"),
    }));
    if (stagedIds.length > 0) {
      const source = withFiles.staged!.source;
      const facts = new Map((await source.declare(ctx.accountId, stagedIds)).map((f) => [f.id, f]));
      for (const [index, id] of stagedIds.entries()) {
        const f = facts.get(id);
        if (inline.length + index < originals && (!f || f.expiresAt.getTime() <= ctx.now().getTime())) {
          throw forwardAttachmentsUnavailable();
        }
        if (!f) throw new ServiceError("not_found", 404, "an uploaded attachment was not found");
        if (f.expiresAt.getTime() <= ctx.now().getTime()) {
          throw new ServiceError("conflict", 409, "an uploaded attachment has expired. Attach the file again and schedule it again.");
        }
        declared += f.sizeBytes;
        rides.push({ filename: f.filename, sizeBytes: f.sizeBytes, contentSha256: f.contentSha256 ?? null });
      }
    }
    refuseOverCap(declared, capFor(mb0?.smtpMaxSizeBytes));
    /** The draft's own files, compared as the send compares them; they rode no request, so only the letter's limit holds them. */
    const ownFiles = async (tx: Tx, rest: number, max: number | null | undefined): Promise<HeldDraftFile[]> => {
      if (seenFiles === undefined) return [];
      const named = await namedDraftFiles(tx, ctx.accountId, draftId, seenFiles, ctx.now(), rides);
      if (named === null) throw draftFilesChanged();
      if (named.length > 0 && !withFiles.draftFiles) throw new ServiceError("validation_failed", 400, "this server keeps no files of drafts");
      if (named.length > 0) {
        refuseOverCap(rest + named.reduce((n, f) => n + f.sizeBytes, 0), Math.min(effectiveAttachmentCap(null, max ?? null), keeping.maxTotalBytes));
      }
      return named;
    };
    const own = await ownFiles(pre, declared, mb0?.smtpMaxSizeBytes);
    declared += own.reduce((n, f) => n + f.sizeBytes, 0);
    if (count > SEND_MAX_ATTACHMENT_PARTS) {
      throw new ServiceError("payload_too_large", 413, `a message takes at most ${SEND_MAX_ATTACHMENT_PARTS} files`);
    }
    await refuseOverQuota(pre, ctx.accountId, draftId, { bytes: declared, files: count }, keeping.quota);

    // 2 · THE BYTES, one file at a time, sealed as each arrives; the plaintext is not kept.
    const rows: SealedFileRow[] = [];
    let fileNo = 0;
    let total = 0;
    for (const f of inline) {
      rows.push(...await sealedFileRows({ accountId: ctx.accountId, draftId, fileNo: fileNo++ }, f, keeping.sealer));
      total += f.content.byteLength;
    }
    for (const id of stagedIds) {
      const original = fileNo < originals;
      const [f] = await withFiles.staged!.source.fetch(ctx.accountId, [id], ctx.now()).catch((error: unknown) => {
        if (original && error instanceof ServiceError) throw forwardAttachmentsUnavailable();
        throw error;
      });
      if (!f && original) throw forwardAttachmentsUnavailable();
      if (!f) throw new ServiceError("not_found", 404, "an uploaded attachment was not found");
      const content = Buffer.from(f.content.buffer, f.content.byteOffset, f.content.byteLength);
      rows.push(...await sealedFileRows(
        { accountId: ctx.accountId, draftId, fileNo: fileNo++ },
        { filename: f.filename, contentType: f.contentType, content }, keeping.sealer,
      ));
      total += content.byteLength;
    }

    const riding = total;
    for (const file of own) {
      const f = await withFiles.draftFiles!.read(file);
      rows.push(...await sealedFileRows({ accountId: ctx.accountId, draftId, fileNo: fileNo++ }, f, keeping.sealer));
      total += f.content.byteLength;
    }

    // 3 · THE TRANSACTION, in the plain path's order: fence, draft lock, every refusal again, the
    // quota under its lock, then the write.
    return asTx(ctx).transaction(async (tx) => {
      await fenceErasedScope(tx, d0, { accountId: ctx.accountId, mailboxId: target.mailboxId });
      const mb = await lockScheduleMailbox(tx, d0, ctx.accountId, target.mailboxId);
      const [d] = await d0.forUpdate(tx.select().from(drafts)
        .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId)))
        .limit(1));
      if (!d) throw new ServiceError("not_found", 404, "draft not found");
      if (d.mailboxId !== target.mailboxId) {
        throw new ServiceError("conflict", 409, "the sender changed while scheduling; schedule it again");
      }
      const recorded = await this.recorded(ctx, tx, draftId, key);
      if (recorded !== null) return { draft: await draftAsWritten(ctx, tx, draftId), seq: recorded };
      refuseTouched(d, ifUpdatedAt);
      refuseUnschedulable(d, ifContentRevision);
      // A removed original must not become an ordinary attachment while these files are prepared.
      const sources = d.forwardSources ?? [];
      if (JSON.stringify(draftForwardSourceTuples(sources)) !== sourceSnapshot) throw forwardAttachmentsUnavailable();
      requireDraftForwardAttachments(sources, rows.filter(({ seq }) => seq === 0));
      refuseDisabled(mb);
      requireSenderName(mb?.displayName, ifSenderName);
      await assertOrganizerRole(bridgeTx(tx), d0, ctx.accountId, d.mailboxId);
      refuseOverCap(riding, capFor(mb?.smtpMaxSizeBytes));
      await ownFiles(bridgeTx(tx), riding, mb?.smtpMaxSizeBytes);
      if (seenFiles === undefined) {
        const unseen = await refuseUncarried(bridgeTx(tx), ctx.accountId, draftId, ctx.now(), () => rows.filter(({ seq }) => seq === 0));
        if (unseen) throw unseen;
      }
      await d0.advisoryLock(tx, SCHEDULED_FILES_QUOTA_LOCK_CLASS, ctx.accountId);
      await refuseOverQuota(tx, ctx.accountId, draftId, { bytes: total, files: count }, keeping.quota);

      const sendKey = randomUUID();
      await dropScheduledFiles(tx, ctx.accountId, draftId);
      for (const row of rows) {
        // scoped-by: the account and mailbox fenced above; d is this account's draft, locked
        await tx.insert(scheduledSendFiles).values({ ...row, sendKey, mailboxId: d.mailboxId, createdAt: ctx.now() });
      }
      // scoped-by: d is the draft loaded by (id, accountId) above; the organizer was just asserted
      await tx.update(drafts).set({
        status: "scheduled", sendAt, sendKey, sendFiles: count, sendError: null, updatedAt: ctx.now(),
        sendName: sendNameFor(sendKey, d.mailboxId, ifSenderName),
        sendClock: sendClockFor(sendKey, clock),
        attachmentNames: pickedNames(sources, rows.filter(({ seq }) => seq === 0)),
      }).where(eq(drafts.id, draftId));
      return this.finishSchedule(ctx, tx, draftId, d.mailboxId, sendAt, key);
    });
  }

  /**
   * `GET /drafts/:id/schedule/files` — a page of the files the appointment keeps, so a letter taken back to edit
   * comes back whole. Asked BEFORE the cancel, which removes them: a file that cannot be read is known while the
   * letter still goes out. Reads only, and only while the appointment stands.
   */
  async files(
    ctx: ServiceContext, draftId: string, after: string | null, keeping: ScheduledFilesKeeping,
  ): Promise<ScheduledFilesPage> {
    const [d] = await asTx(ctx).select({ status: drafts.status, sendKey: drafts.sendKey, sendFiles: drafts.sendFiles })
      .from(drafts).where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId))).limit(1);
    if (!d) throw new ServiceError("not_found", 404, "draft not found");
    if (d.status !== "scheduled" || d.sendKey === null) {
      throw new ServiceError("conflict", 409, "this message is no longer scheduled");
    }
    const page = await scheduledFilesPage(
      ctx.db, { accountId: ctx.accountId, draftId, sendKey: d.sendKey, expected: d.sendFiles },
      after, keeping.atRest === "sealed" ? keeping.sealer.open : undefined,
    );
    if (page === null) throw new ServiceError("not_found", 404, "this message's files could not be read back");
    return page;
  }

  /** `DELETE /drafts/:id/schedule` — take the appointment off; the row is an ordinary draft again. */
  async cancel(ctx: ServiceContext, draftId: string, ifScheduleRevision?: string): Promise<DraftMutation> {
    return withAccountTx(ctx, async (tx) => {
      // Keep the lock through cancellation and file removal. The worker and a rebooking both take this lock.
      if (ifScheduleRevision !== undefined) {
        const [row] = await dialect(ctx.db).forUpdate(
          tx.select({ status: drafts.status, sendKey: drafts.sendKey, sendAt: drafts.sendAt }).from(drafts)
            .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId))).limit(1));
        if (!row) throw new ServiceError("not_found", 404, "draft not found");
        if (row.status === "scheduled" && (!row.sendKey || scheduleRevision(row.sendKey) !== ifScheduleRevision)) {
          throw new ServiceError("stale_press", 409, "a newer scheduled send stands", { sendAt: row.sendAt?.toISOString() }, false);
        }
      }
      const cancelled = await tx.update(drafts).set({
        status: "draft", sendAt: null, sendKey: null, sendName: null, sendClock: null, updatedAt: ctx.now(),
      })
        .where(and(
          eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId),
          eq(drafts.status, "scheduled"),
        ))
        .returning({ id: drafts.id, sendFiles: drafts.sendFiles });
      // The files go with the appointment; `send_files` stays as the mark that they were not kept.
      if (cancelled.length > 0 && cancelled[0]!.sendFiles > 0) await dropScheduledFiles(tx, ctx.accountId, draftId);

      if (cancelled.length === 0) {
        // Zero rows is four different answers. The row lock so the read waits out whichever
        // writer beat us and reports the SETTLED state, not a snapshot from before it.
        const [row] = await dialect(ctx.db).forUpdate(
          tx.select({ status: drafts.status, sendAt: drafts.sendAt }).from(drafts)
            .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId)))
            .limit(1));
        if (!row) throw new ServiceError("not_found", 404, "draft not found");
        // Already an ordinary draft with no appointment: the asked-for state. Idempotent
        // success (a double-tap, a retry after a blip) rather than an error about a schedule
        // that is already gone — `createFolder`'s "already exists is the asked-for state".
        if (row.status === "draft" && row.sendAt === null) {
          return this.finish(ctx, tx, draftId, await recordChange(tx, {
            accountId: ctx.accountId, entityType: "draft", entityId: draftId, op: "update", meta: null,
          }));
        }
        // 'draft' WITH send_at standing is the worker's claim window; 'sending'/'sent'/
        // 'unverified' are past it. Either way the send is no longer cancellable, and saying
        // "cancelled" over mail that is leaving would be the worst false sentence available.
        throw new ServiceError("conflict", 409, "this message is already being sent");
      }

      return this.finish(ctx, tx, draftId, await recordChange(tx, {
        accountId: ctx.accountId, entityType: "draft", entityId: draftId, op: "update", meta: null,
      }));
    });
  }

  /**
   * The appointment time, validated. A PAST time is refused rather than rounded to "now": the
   * user asked for a time and got a different one is exactly the surprise "send later" must not
   * produce — the client refuses before the wire (its picker cannot express the past), and this
   * is the authoritative copy of the same rule against the SERVER's clock, which is the clock
   * the worker's due scan runs on.
   */
  private validSendAt(raw: unknown, now: Date): Date {
    if (typeof raw !== "string" || raw.length === 0) {
      throw new ServiceError("validation_failed", 400, "sendAt is required (an ISO 8601 timestamp)");
    }
    // TOTAL, and refused BY NAME. `Date.parse` rolled February 30 into March 2 and read a time
    // with no offset in the server's zone, so a message left at a moment the person never chose.
    const read = readInstant(raw);
    if (!read.ok) throw new ServiceError("validation_failed", 400, instantRefusal("sendAt", read.why));
    const t = read.at.getTime();
    if (t > now.getTime() + SCHEDULE_MAX_AHEAD_MS) {
      throw new ServiceError("validation_failed", 400, "sendAt is more than a year away; pick a closer time");
    }
    return read.at;
  }

  // The save before the appointment already included the signature. A device opening
  // this reply needs to know that even if it never saw the press.
  private async expiredReply(ctx: ServiceContext, id: string, revision: string, key?: string) {
    const db = dialect(ctx.db);
    return withAccountTx(ctx, async (tx) => {
      const match = and(eq(drafts.id, id), eq(drafts.accountId, ctx.accountId));
      const [target] = await tx.select({ mailboxId: drafts.mailboxId, parent: drafts.inReplyToMessageId })
        .from(drafts).where(match).limit(1);
      if (!target?.parent) return;
      await lockScheduleMailbox(tx, db, ctx.accountId, target.mailboxId);
      // scoped-by: `match` is (id, accountId), read once above to learn which mailbox to lock
      const [d] = await db.forUpdate(tx.select().from(drafts).where(match).limit(1));
      if (!d?.inReplyToMessageId || d.mailboxId !== target.mailboxId || d.status !== "draft" || d.sendKey ||
          d.sendAt || draftContentRevision(d) !== revision || await this.recorded(ctx, tx, id, key) !== null) return;
      if (d.sendError) return true;
      await assertOrganizerRole(tx, db, ctx.accountId, d.mailboxId);
      // scoped-by: `match` is (id, accountId); the row is locked and the organizer was just asserted
      await tx.update(drafts).set({
        sendError: REPLY_TIME_PASSED_SENTENCE, updatedAt: ctx.now(),
      }).where(match);
      await recordChange(tx, { accountId: ctx.accountId, entityType: "draft", entityId: id, op: "update", meta: null });
      return true;
    });
  }

  /** The DTO as this write left it, read inside its transaction (`draftAsWritten`), paired with the emitted seq. */
  private async finish(ctx: ServiceContext, tx: LedgerTx, id: string, seq: bigint): Promise<DraftMutation> {
    return { draft: await draftAsWritten(ctx, tx, id), seq: Number(seq) };
  }
}

export const scheduleService = new ScheduleService();
