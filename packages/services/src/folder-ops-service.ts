import { retireFolderPreferences } from "@trafficflow/core/adapters/drizzle-repo";
import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { dialect } from "@trafficflow/db/dialect";
// `@trafficflow/core/mail`, NOT the default barrel — `folders.ts`'s rule, same reason: this
// module is imported beside it and must never pull the classifier/drafter graph anywhere.
import { folderNameError } from "@trafficflow/core/mail";
import { assertOrganizerRole, carryBinding, claimIdempotencyKey, readIdempotencyKey, folderOps, folderState, lockAccountRuleKeys, lockSettingsStamp, mailboxFolders, mailboxes, messages, recordChange, type LedgerTx, type Tx } from "@trafficflow/db";
import { bridgeTx, withAccountTx, type ServiceContext } from "./context.js";
import { lockAccountRow } from "./account-lock.js";
import { ServiceError, IdempotencyRaceLost } from "./errors.js";
import { fenceErasedMailboxOnly } from "./erasure-fence.js";
import { folderInventoryProbe, refuseOverFolderInventory } from "./read-bounds.js";
import type { MoveIdempotency } from "./message-service.js";
import { foldersEnabled, userFolderById, userFolderExclusion, type UserFolderRow } from "./folders.js";
import { folderRowToDTO } from "./dto/materialize.js";
import type {
  FolderDTO,
  UntrustedBody,
  FolderCreateBody as WireFolderCreateBody,
  FolderRenameBody as WireFolderRenameBody,
} from "@ohmail/wire";

/**
 * The folder verbs — create / rename / delete, as USER COMMANDS (FOLDERS-SPEC.md stage 2). Every
 * verb is a real IMAP write, and the API never opens IMAP — so this service records the COMMAND
 * (`folder_ops`, mail 0074), appends the `folder` change row, and rings `sync_requested_at`; the
 * worker's `folderOpsPass` executes inside the mailbox's serial cycle and deletes the row.
 * PENDING MARKERS, never pretended completion: `FolderDTO.name` stays the mailbox's truth
 * throughout. One command in flight per SUBTREE: UNIQUE(folder_id) at the database, {@link
 * assertNoOpOverlap} widening to the subtree and rename target. A FAILED command keeps its row
 * and blocks new commands until dismissed — a refusal cannot be steamrolled by a retry loop.
 */

const asTx = (ctx: ServiceContext): Tx => bridgeTx(ctx.db);

/** The verb's idempotency claim, inside its transaction — `MessageService.move`'s exact rule:
 *  a retry whose response was lost must replay the stored answer, never re-run a command the
 *  worker may already be executing. */
async function claimVerb(
  tx: Tx, ctx: ServiceContext, idem: MoveIdempotency | null | undefined,
  dto: unknown, seq: bigint | null, status = 200,
): Promise<void> {
  if (!idem) return;
  const claimed = await claimIdempotencyKey(tx, {
    accountId: ctx.accountId,
    key: idem.key,
    requestHash: idem.requestHash,
    // The verb's OWN status — a create replays as the 201 it answered, not a generic 200.
    responseStatus: status,
    responseJson: dto,
    seq: seq === null ? null : Number(seq),
    now: ctx.now(),
  });
  if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, idem.key);
}

/**
 * The POST-LOCK idempotency re-read. Two simultaneous same-key requests can both miss the
 * middleware's pre-handler lookup (the winner's row is uncommitted); the loser then parks on
 * the mailbox lock and, resumed, would fail an overlap or collision check on the WINNER'S OWN
 * command — a 409 for a request that succeeded. Re-reading the key once the lock is held sees
 * the winner's committed row, and the race-lost throw makes the middleware replay it.
 */
async function recheckIdempotency(
  tx: Tx, ctx: ServiceContext, idem: MoveIdempotency | null | undefined,
): Promise<void> {
  if (!idem) return;
  const stored = await readIdempotencyKey(tx, ctx.accountId, idem.key, ctx.now());
  if (stored !== null) throw new IdempotencyRaceLost(ctx.accountId, idem.key);
}

/** `POST /folders` body, as it arrives: the wire's, every field still to be judged. */
export type FolderCreateBody = UntrustedBody<WireFolderCreateBody>;
/** `PATCH /folders/:id` body — the new full canonical path, as it arrives. */
export type FolderRenameBody = UntrustedBody<WireFolderRenameBody>;

/** The delete confirm's server-truth numbers ("N messages across M folders move to Trash"). */
export interface FolderScopeSummary { folders: number; messages: number }

interface MailboxRow { id: string; status: string; trashFolder: string | null }

export class FolderOpsService {
  /**
   * CREATE — insert the inventory row (the instant, honest render) + the command + the change
   * row, one transaction. The worker's `mailboxCreate` is idempotent against "already exists",
   * so a crash after commit costs one redundant CREATE and nothing else.
   */
  async create(
    ctx: ServiceContext, body: FolderCreateBody,
    opts: { idempotency?: MoveIdempotency | null } = {},
  ): Promise<{ dto: FolderDTO; seq: number | null }> {
    const mailboxId = typeof body?.mailboxId === "string" ? body.mailboxId : "";
    const name = typeof body?.name === "string" ? body.name : "";
    await this.requireFolders(ctx);
    this.validName(name);

    return asTx(ctx).transaction(async (tx) => {
      /* THE ACCOUNT ROW FOR SHARE, every verb's first statement: the key's claim reads it, and read
         after the mailbox row and the counter it deadlocked a PATCH or an erasure holding it. Not the
         fence: the inventory row is fenced on its mailbox, which the body names and is not proven ours. */
      await lockAccountRow(tx as LedgerTx, dialect(ctx.db), ctx.accountId, "share");
      // Before the mailbox row: a Screener decision holds this lock, then the counter, then that row.
      await lockAccountRuleKeys(tx, ctx.accountId);
      await this.requireCommandableMailbox(tx, ctx, mailboxId);
      /* THE ERASURE FENCE, on the row the line above already took `FOR UPDATE`, so it adds no
         lock. The inventory row this verb inserts hangs off `mailboxes` alone: that key refuses
         the ACCOUNT sweep, which deletes the parent, and says nothing about the mailbox's own
         erasure, which leaves the row standing as the tombstone. The refusal above keys on
         `status`, a different column with its own meanings (a stand-down writes it too). */
      await fenceErasedMailboxOnly(tx, dialect(ctx.db), mailboxId);
      await recheckIdempotency(tx, ctx, opts.idempotency);
      await this.assertNoOpOverlap(tx, mailboxId, [name]);
      const inserted = await tx.insert(mailboxFolders)
        .values({ mailboxId, accountId: ctx.accountId, folder: name })
        .onConflictDoNothing()
        .returning({ id: mailboxFolders.id });
      const row = inserted[0];
      if (!row) throw new ServiceError("conflict", 409, "a folder with that name already exists");
      await tx.insert(folderOps).values({
        accountId: ctx.accountId, mailboxId, folderId: row.id, op: "create",
        requestedAt: ctx.now(), updatedAt: ctx.now(),
      });
      const s = await recordChange(tx, {
        accountId: ctx.accountId, entityType: "folder", entityId: row.id, op: "create", meta: null,
      });
      await this.ringDoorbell(tx, mailboxId, ctx.now());
      return this.answer(tx, ctx, row.id, s, opts.idempotency, 201);
    });
  }

  /**
   * RENAME — one wire act for rename AND move (a move is a rename under a new parent; the
   * stage-2 UI ships rename-in-place, the vocabulary already carries both). The subtree, the
   * messages' folder addresses and the cursors all follow when the WORKER lands the swap — in
   * one transaction, beside the IMAP RENAME it mirrors. Here: the command, the pending marker,
   * the doorbell.
   */
  async rename(
    ctx: ServiceContext, id: string, body: FolderRenameBody,
    opts: { idempotency?: MoveIdempotency | null } = {},
  ): Promise<{ dto: FolderDTO; seq: number | null }> {
    const name = typeof body?.name === "string" ? body.name : "";
    await this.requireFolders(ctx);
    this.validName(name);
    const subject = await this.requireSubject(ctx, id);
    if (subject.folder === name) {
      throw new ServiceError("validation_failed", 400, "that is already the folder's name");
    }
    if (name.startsWith(subject.folder + "/")) {
      throw new ServiceError("validation_failed", 400, "a folder cannot move into its own subtree");
    }

    return asTx(ctx).transaction(async (tx) => {
      await lockAccountRow(tx as LedgerTx, dialect(ctx.db), ctx.accountId, "share");
      await lockAccountRuleKeys(tx, ctx.accountId);
      await this.requireCommandableMailbox(tx, ctx, subject.mailboxId);
      await fenceErasedMailboxOnly(tx, dialect(ctx.db), subject.mailboxId);
      await recheckIdempotency(tx, ctx, opts.idempotency);
      await this.assertNoOpOverlap(tx, subject.mailboxId, [subject.folder, name]);
      const [collision] = await tx.select({ id: mailboxFolders.id }).from(mailboxFolders)
        .where(and(eq(mailboxFolders.mailboxId, subject.mailboxId), eq(mailboxFolders.folder, name)))
        .limit(1);
      if (collision) throw new ServiceError("conflict", 409, "a folder with that name already exists");
      await tx.insert(folderOps).values({
        accountId: ctx.accountId, mailboxId: subject.mailboxId, folderId: id,
        op: "rename", toFolder: name, requestedAt: ctx.now(), updatedAt: ctx.now(),
      });
      const s = await recordChange(tx, {
        accountId: ctx.accountId, entityType: "folder", entityId: id, op: "update", meta: null,
      });
      await this.ringDoorbell(tx, subject.mailboxId, ctx.now());
      return this.answer(tx, ctx, id, s, opts.idempotency);
    });
  }

  /**
   * DELETE — the ratified ceremony: the worker files the subtree's messages to native `\Trash`
   * (the delete verb's exact semantics — NEVER an expunge), children first, then removes each
   * empty folder (IMAP DELETE), then tombstones the inventory. Refused UP FRONT when the
   * mailbox has no discovered Trash — the only alternatives are an expunge (forbidden) or a
   * delete that strands mail, and both are worse than the sentence.
   */
  async remove(
    ctx: ServiceContext, id: string,
    opts: { idempotency?: MoveIdempotency | null } = {},
  ): Promise<{ dto: FolderDTO; seq: number | null }> {
    await this.requireFolders(ctx);
    const subject = await this.requireSubject(ctx, id);

    return asTx(ctx).transaction(async (tx) => {
      await lockAccountRow(tx as LedgerTx, dialect(ctx.db), ctx.accountId, "share");
      await lockAccountRuleKeys(tx, ctx.accountId);
      const mb = await this.requireCommandableMailbox(tx, ctx, subject.mailboxId);
      await fenceErasedMailboxOnly(tx, dialect(ctx.db), subject.mailboxId);
      if (mb.trashFolder === null) {
        throw new ServiceError(
          "no_trash_folder", 422,
          "this mailbox has no Trash folder, and ohmail never expunges — delete the folder in your own mail client instead",
        );
      }
      await recheckIdempotency(tx, ctx, opts.idempotency);
      await this.assertNoOpOverlap(tx, subject.mailboxId, [subject.folder]);
      await tx.insert(folderOps).values({
        accountId: ctx.accountId, mailboxId: subject.mailboxId, folderId: id,
        op: "delete", requestedAt: ctx.now(), updatedAt: ctx.now(),
      });
      const s = await recordChange(tx, {
        accountId: ctx.accountId, entityType: "folder", entityId: id, op: "update", meta: null,
      });
      await this.ringDoorbell(tx, subject.mailboxId, ctx.now());
      return this.answer(tx, ctx, id, s, opts.idempotency);
    });
  }

  /**
   * DISMISS a FAILED command — the only way past a refusal, deliberately manual: the sentence
   * was for the user, and a retry loop that clears it unread would hide the one honest signal.
   * A failed CREATE takes its never-created inventory row with it (there is nothing on the
   * server to keep showing); a failed rename/delete leaves the folder exactly as the mailbox
   * has it. A PENDING command cannot be dismissed — the worker may be mid-execution, and a
   * cancel that races an IMAP write would make the marker lie in whichever direction lost.
   */
  async dismiss(
    ctx: ServiceContext, id: string,
    opts: { idempotency?: MoveIdempotency | null } = {},
  ): Promise<{ dto: FolderDTO | null; seq: number | null }> {
    await this.requireFolders(ctx);
    const subject = await this.requireSubject(ctx, id);
    if (!subject.op) throw new ServiceError("not_found", 404, "no failed change to dismiss");
    if (subject.op.error === null) {
      throw new ServiceError("conflict", 409, "that change is still being made on your mail server");
    }
    const wasCreate = subject.op.kind === "create";

    // The account fence, the same first lock: an erasure that came first is refused 410 before any write.
    return withAccountTx(ctx, async (tx) => {
      await recheckIdempotency(tx, ctx, opts.idempotency);
      if (wasCreate) {
        await lockSettingsStamp(tx, ctx.accountId, ctx.now());
        const changed = await retireFolderPreferences(tx, ctx.accountId, new Set([id]));
        // CASCADE takes the op row with the inventory row.
        // scoped-by: id was proved this account's by requireSubject(ctx, id) above
        await tx.delete(mailboxFolders).where(eq(mailboxFolders.id, id));
        if (changed) await recordChange(tx, {
          accountId: ctx.accountId, entityType: "settings", entityId: ctx.accountId, op: "update", meta: null,
        });
        const s = await recordChange(tx, {
          accountId: ctx.accountId, entityType: "folder", entityId: id, op: "delete", meta: null,
        });
        await claimVerb(tx, ctx, opts.idempotency, { dismissed: true }, s);
        return { dto: null, seq: s === null ? null : Number(s) };
      }
      // scoped-by: id was proved this account's by requireSubject(ctx, id) above
      await tx.delete(folderOps).where(eq(folderOps.folderId, id));
      const s = await recordChange(tx, {
        accountId: ctx.accountId, entityType: "folder", entityId: id, op: "update", meta: null,
      });
      return this.answer(tx, ctx, id, s, opts.idempotency);
    });
  }

  /**
   * The delete confirm's numbers — `folders` counts the subtree including the subject;
   * `messages` counts undeleted mirror rows whose effective folder (`folder_state` desired,
   * else the locator) sits in the subtree, the same derivation `MessageDTO.folder` uses, so
   * the number is the one the views agree with. It is the count of what ohmail HAS SEEN — the
   * worker's sweep deliberately moves everything, ingested or not — and the confirm's sentence
   * says exactly that rather than presenting the number as the delete's total.
   */
  async summary(ctx: ServiceContext, id: string): Promise<FolderScopeSummary> {
    await this.requireFolders(ctx);
    const subject = await this.requireSubject(ctx, id);
    const db = ctx.db;
    /* BOUNDED AT THE READ — see `read-bounds.ts`. This selected every folder row the mailbox
     * has, which is a collection the user's own IMAP server sizes and nothing here ceilings; the
     * array then became an `IN` list, so the failure at the driver's parameter limit was a 500 on
     * this confirm screen. One row past the ceiling is read so the refusal can be told from an
     * answer, and a refusal is what comes back — a COUNT answered from an arbitrary subset would
     * be a wrong number presented as a right one. The exclusion stays in JS: it decides a
     * user-facing number and moving it into SQL is a different change. */
    const all = await db.select({ folder: mailboxFolders.folder, sentFolder: mailboxes.sentFolder }).from(mailboxFolders)
      .innerJoin(mailboxes, eq(mailboxes.id, mailboxFolders.mailboxId))
      .where(and(eq(mailboxFolders.mailboxId, subject.mailboxId), eq(mailboxes.accountId, ctx.accountId)))
      .limit(folderInventoryProbe());
    refuseOverFolderInventory(all, "this folder");
    const subtree = all
      .filter((r) => (r.folder === subject.folder || r.folder.startsWith(subject.folder + "/"))
        && userFolderExclusion(r.folder, r.sentFolder) === null)
      .map((r) => r.folder);
    if (subtree.length === 0) return { folders: 0, messages: 0 };

    const [row] = await db
      .select({ n: dialect(ctx.db).castInt(sql`count(*)`).mapWith(Number) as unknown as SQL<number> })
      .from(messages)
      .leftJoin(folderState, eq(folderState.messageId, messages.id))
      .where(and(
        eq(messages.mailboxId, subject.mailboxId),
        eq(messages.accountId, ctx.accountId),
        isNull(messages.deletedAt),
        inArray(
          sql`coalesce(${folderState.desiredFolder}, ${messages.nativeLocator}->>'folder')`,
          subtree,
        ),
      ));
    return { folders: subtree.length, messages: row?.n ?? 0 };
  }

  // ── shared gates ──────────────────────────────────────────────────────────────────────────

  private async requireFolders(ctx: ServiceContext): Promise<void> {
    if (!(await foldersEnabled(ctx.db, ctx.accountId))) {
      throw new ServiceError("folders_disabled", 409, "turn on “Use folders” first");
    }
  }

  /** The subject folder, account-scoped through the participation-filtered read (404 otherwise). */
  private async requireSubject(ctx: ServiceContext, id: string): Promise<UserFolderRow> {
    const row = await userFolderById(ctx.db, ctx.accountId, id);
    if (!row) throw new ServiceError("not_found", 404, "folder not found");
    return row;
  }

  /**
   * The mailbox a command may be recorded against: the account's own, participating in folders,
   * and not stood down — a `disabled` mailbox is another organizer's (a local install holds the
   * lease), and a command Cloud's worker will never execute is a lie in a table.
   */
  private async requireCommandableMailbox(tx: Tx, ctx: ServiceContext, mailboxId: string): Promise<MailboxRow> {
    const [mb] = await dialect(ctx.db).forUpdate(tx
      .select({
        id: mailboxes.id, status: mailboxes.status, trashFolder: mailboxes.trashFolder,
        // Mail 0083 — see the refusal below.
        organizerRole: mailboxes.organizerRole,
      })
      .from(mailboxes)
      .where(and(
        eq(mailboxes.id, mailboxId),
        eq(mailboxes.accountId, ctx.accountId),
        isNull(mailboxes.foldersDisabledAt),
      ))
      // The row lock, and it is the concurrency design of the whole enqueue: the overlap check
      // below reads `folder_ops` without a predicate lock, so two concurrent commands for a
      // parent and its child would each see no in-flight sibling and both insert — different
      // folder_ids, so UNIQUE stops neither, and whichever the worker ran second would execute
      // against a tree the first had reshaped. Serializing enqueues on the MAILBOX row makes
      // the second transaction's overlap read see the first's committed row.
      .limit(1));
    if (!mb) throw new ServiceError("not_found", 404, "mailbox not found");
    if (mb.status === "disabled") {
      throw new ServiceError(
        "mailbox_stood_down", 409,
        "this mailbox is organized by your local install — make folder changes there",
      );
    }
    /**
     * And the ROLE, which `status` stopped answering (mail 0083). The old refusal keyed on
     * `disabled` — a demoted install is now `reader` with `status = 'connected'`, so this door
     * admitted the exact case it was written to refuse. The worst of the doors touched: the pass
     * CREATES, RENAMES or DELETES a real folder on the person's server, a delete moving the
     * subtree's mail to Trash; the row would wait for the first cycle after a promotion.
     * `assertOrganizerRole` rather than an inline check: the refusal is the SAME sentence every
     * door gives, and the census can see this door — it discovers guard calls, not write doors.
     * The row lock is already held.
     */
    await assertOrganizerRole(tx, dialect(ctx.db), ctx.accountId, mailboxId);
    return mb;
  }

  /** The structural validation both sides share — see `folderNameError` (core) for the codes. */
  private validName(name: string): void {
    const err = folderNameError(name);
    if (err !== null) {
      throw new ServiceError("validation_failed", 400, `folder_name_${err}`);
    }
    // A typed name, by the rule alone: the recorded Sent already has an inventory row, which the insert refuses.
    const excluded = userFolderExclusion(name, null);
    if (excluded !== null) {
      throw new ServiceError("validation_failed", 400, "folder_name_reserved");
    }
  }

  /**
   * NO in-flight command may prefix-overlap this verb's paths. Two overlapping commands have no
   * defined order, and the worker's pass derives paths at execution time — a stale sibling would
   * execute against a tree the earlier command already reshaped. Ops resolve in seconds; the
   * refusal is one honest sentence.
   */
  private async assertNoOpOverlap(tx: Tx, mailboxId: string, paths: readonly string[]): Promise<void> {
    const ops = await tx
      .select({ subject: mailboxFolders.folder, to: folderOps.toFolder })
      .from(folderOps)
      .innerJoin(mailboxFolders, eq(mailboxFolders.id, folderOps.folderId))
      .where(eq(folderOps.mailboxId, mailboxId));
    const overlaps = (a: string, b: string): boolean =>
      a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
    for (const op of ops) {
      for (const p of paths) {
        if (overlaps(op.subject, p) || (op.to !== null && overlaps(op.to, p))) {
          throw new ServiceError(
            "conflict", 409,
            "another change to that folder is still being made on your mail server — it settles in seconds",
          );
        }
      }
    }
  }

  /**
   * The doorbell (`sync_requested_at`, mail 0049): the worker's ~3 s kick pass triggers an
   * out-of-band cycle, whose `folderOpsPass` executes the command — so the verb settles in
   * seconds instead of a poll interval. Written with millisecond precision (a JS date), which
   * the kick pass's text-exact compare-and-clear handles either way.
   */
  private async ringDoorbell(tx: Tx, mailboxId: string, now: Date): Promise<void> {
    await tx.update(mailboxes).set({ syncRequestedAt: now }).where(eq(mailboxes.id, mailboxId));
  }

  /**
   * The verb's echo: the subject's fresh DTO (marker included) + the write's `X-Sync-Seq`,
   * read INSIDE the verb's transaction so the idempotency claim can store the exact response
   * a replay must answer with (`MessageService.delete`'s rule).
   */
  private async answer(
    tx: Tx, ctx: ServiceContext, id: string, seq: bigint | null,
    idem?: MoveIdempotency | null, status = 200,
  ): Promise<{ dto: FolderDTO; seq: number | null }> {
    const row = await userFolderById(carryBinding(ctx.db, tx), ctx.accountId, id);
    if (!row) throw new ServiceError("internal", 500, "folder vanished after write");
    const dto = folderRowToDTO(row);
    await claimVerb(tx, ctx, idem, dto, seq, status);
    return { dto, seq: seq === null ? null : Number(seq) };
  }
}
