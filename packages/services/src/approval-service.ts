import type { ApprovalDTO, Page } from "@ohmail/wire";
import { and, asc, eq, gt } from "drizzle-orm";
import {
  approvals, routingDecisions, messages, folderState, claimIdempotencyKey, lockAccountRuleKeys, recordChange,
  assertOrganizerRole, recordLearningSignal, type Tx,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import type { AdapterPort, Destination, NativeLocator } from "@trafficflow/core/mail";
import { applyReconcileAction, createLogger } from "@trafficflow/core/mail";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { bridgeTx, bridgeDb, withAccountTx, type Db, type ServiceContext } from "./context.js";
import { ServiceError, IdempotencyRaceLost } from "./errors.js";
import {
  moveDestinationWord, routeMailboxWrite, writeReaderRequest, type PendingRequest,
} from "./reader-request.js";
import { LearningService } from "./learning-service.js";
import { patternKeyFor } from "./learning-service.js";
import { materializeApproval } from "./dto/materialize.js";
import { clampLimit, decodeListCursor, encodeListCursor } from "./pagination.js";

export interface ApprovalDeps {
  /**
   * The IMAP write-path adapter for the inline approved move (OUTSIDE the tx).
   * OPTIONAL: the serverless API constructs the service WITHOUT one — the DB
   * tx still sets folder_state `pending` + emits the move change, and the always-on
   * worker performs the physical IMAP move on its next reconcile cycle.
   */
  adapter?: AdapterPort;
  learning?: LearningService;
}

export interface ApprovalDecisionBody {
  decision: "approve" | "reject";
}

/** Idempotency handle threaded in by the route; the row is written IN the decide tx. */
export interface ApprovalIdempotency {
  key: string;
  requestHash: string;
}

export interface ListApprovalsOptions {
  status?: "pending" | "approved" | "rejected" | "expired";
  cursor?: string;
  limit?: number;
}

/** Materialize inside the ambient tx (reads its uncommitted writes) — same query surface as Db. */
const asDb = (tx: Tx): Db => bridgeDb(tx);
const learningLog = createLogger({ service: "learning" });

/**
 * ApprovalService. Lists pending approvals and resolves them. On
 * **approve** the stored routing payload is executed via the reconciler write-path
 * — the physical move runs OUTSIDE the DB transaction — the approval +
 * routing decision flip to `approved`, a `move` change is emitted, and the action
 * feeds the learning loop as a POSITIVE signal (advancing graduation counters via
 * SQL). On **reject** the approval flips to `rejected`, an override is
 * recorded, and the learning loop is fed a NEGATIVE signal (demotion). Deciding an
 * already-resolved/expired approval is a 422.
 */
export class ApprovalService {
  private readonly learning: LearningService;
  constructor(private readonly deps: ApprovalDeps) {
    this.learning = deps.learning ?? new LearningService();
  }

  async list(ctx: ServiceContext, opts: ListApprovalsOptions = {}): Promise<Page<ApprovalDTO>> {
    const limit = clampLimit(opts.limit);
    const filters = [eq(approvals.accountId, ctx.accountId)];
    if (opts.status) filters.push(eq(approvals.status, opts.status));
    if (opts.cursor) filters.push(gt(approvals.id, decodeListCursor(opts.cursor)));

    // scoped-by: `filters` above leads with eq(approvals.accountId, ctx.accountId)
    const rows = await ctx.db.select({ id: approvals.id }).from(approvals)
      .where(and(...filters)).orderBy(asc(approvals.id)).limit(limit + 1);

    const pageRows = rows.slice(0, limit);
    const items: ApprovalDTO[] = [];
    for (const r of pageRows) {
      const dto = await materializeApproval(ctx.db, ctx.accountId, r.id);
      if (dto) items.push(dto);
    }
    const nextCursor = rows.length > limit ? encodeListCursor(pageRows[pageRows.length - 1]!.id) : null;
    return { items, nextCursor };
  }

  async decide(
    ctx: ServiceContext, id: string, b: ApprovalDecisionBody,
    opts: { idempotency?: ApprovalIdempotency | null } = {},
  ): Promise<ApprovalDTO> {
    const [appr] = await ctx.db.select().from(approvals)
      .where(and(eq(approvals.id, id), eq(approvals.accountId, ctx.accountId))).limit(1);
    if (!appr) throw new ServiceError("not_found", 404, "approval not found");
    // A FAST REFUSAL, and only that — it names the status a user sees ("already rejected")
    // without doing the work. What makes the decision single is the claim in the tx below;
    // this check is free to be stale, and is.
    if (appr.status !== "pending") {
      throw new ServiceError("unprocessable", 422, `approval already ${appr.status}`);
    }
    const expired = appr.expiresAt != null && appr.expiresAt.getTime() <= ctx.now().getTime();
    if (expired) throw new ServiceError("unprocessable", 422, "approval has expired");

    // Resolve the target folder + the message's current native location (reads before the tx, step 1).
    const target = extractFolder(appr.payload);
    let msg: {
      id: string; fromAddress: string; locator: NativeLocator; observedFolder: string;
      mailboxId: string; dedupKey: string;
    } | null = null;
    /* WHETHER THE APPROVED MOVE TRAVELLED INSTEAD OF LANDING. Read after the transaction by the
       IMAP apply at the foot of this method — see there for why it is the sharpest line here. */
    let movePending: PendingRequest | null = null;
    if (appr.messageId) {
      const [m] = await ctx.db.select({
        id: messages.id, fromAddress: messages.fromAddress, nativeLocator: messages.nativeLocator,
        observedFolder: folderState.observedFolder,
        /* Mail 0094 — which mailbox this message is in, so the approve arm can ask who organizes
           it, and the name BOTH installs have for the message, so a request can address it. */
        mailboxId: messages.mailboxId, dedupKey: messages.dedupKey,
      }).from(messages).leftJoin(folderState, eq(folderState.messageId, messages.id))
        .where(and(eq(messages.id, appr.messageId), eq(messages.accountId, ctx.accountId))).limit(1);
      if (m) {
        const loc = (m.nativeLocator as NativeLocator | null) ?? { folder: m.observedFolder ?? "INBOX", ref: "0:0" };
        msg = {
          id: m.id, fromAddress: m.fromAddress, locator: loc,
          observedFolder: m.observedFolder ?? loc.folder,
          mailboxId: m.mailboxId, dedupKey: m.dedupKey,
        };
      }
    }

    const approve = b.decision === "approve";
    const label = approve ? "positive" : "negative";

    // ── DB tx: flip status, (approve) re-route folder-state, emit change_log, feed learning (step 2) ──
    /* THE LOCK ORDER, because one held message can meet a Screener decision and a move at once: the
       fence, the rule-key lock, the message's `folder_state` row, the change-log counter, then the
       graduation's row. A decision takes its counter early under the rule-key lock, so the two
       queue on that lock; a move takes the row before the counter, as this does. */
    const dto = await withAccountTx(ctx, async (tx) => {
      await lockAccountRuleKeys(bridgeTx(tx), ctx.accountId);
      /**
       * The status flip is a CLAIM, not a write — the `pending` check above is only a fast
       * refusal outside this transaction. A primary-key-only qual is check-then-act, and row
       * locking does not rescue it (EvalPlanQual re-checks a predicate never in doubt): BOTH
       * decisions land. Measured on two devices answering one card: two `approval/update` deltas,
       * and with the presses swapped, `rejected` recorded over mail the approve had already
       * re-routed. So the state predicate is repeated IN the UPDATE and the returned row count IS
       * the decision; the loser throws, rolling back every effect and answering the standard 422.
       * `accountId` rides along: an id is not an authorisation.
       */
      const claimed = await tx.update(approvals)
        .set({ status: approve ? "approved" : "rejected", updatedAt: ctx.now() })
        .where(and(
          eq(approvals.id, id),
          eq(approvals.accountId, ctx.accountId),
          eq(approvals.status, "pending"),
        ))
        .returning({ id: approvals.id });
      if (claimed.length === 0) {
        // Deliberately NOT re-read to name the winning status. The row is whatever the other
        // decider just wrote, the 422 is the same either way, and a second read inside this
        // transaction is one more thing that can be wrong about a decision it did not make.
        throw new ServiceError("unprocessable", 422, "approval already decided");
      }
      if (appr.routingDecisionId) {
        // scoped-by: appr.routingDecisionId is the FK of the approval row claimed above by (id, accountId, pending)
        await tx.update(routingDecisions)
          .set({ status: approve ? "approved" : "rejected", updatedAt: ctx.now() })
          .where(eq(routingDecisions.id, appr.routingDecisionId));
      }

      let movedHere = false;
      if (approve && msg && target) {
        /**
         * An approved move is a MOVE, so it asks who organizes the mailbox (mail 0094). This arm
         * writes `folder_state.desired_folder` with `last_set_by: 'us'` and the reconciler turns
         * that into a physical IMAP move — the same row as `MessageService.move`. It once had no
         * organizer check, so on a mailbox this install only reads, approving a card filed
         * somebody's mail from a machine not arranging it. The approval itself still resolves
         * here: the person decided, and the learning signal is about their judgement — only the
         * MOVE travels, which keeps a reader's Approvals list usable.
         */
        const route = await routeMailboxWrite(
          bridgeTx(tx), ctx.accountId, msg.mailboxId, "message.move",
        );
        if (route.route === "request") {
          movePending = await writeReaderRequest(bridgeTx(tx), ctx, {
            mailboxId: msg.mailboxId, kind: "message.move", holder: route.holder,
            payload: { dedupKey: msg.dedupKey, destination: moveDestinationWord(target) },
          });
          /* NO `folder_state`, NO `move` change — a request writes desired state on the machine
             that holds the mailbox and nothing on this one. And nothing here spends a seq:
             the approval's own `update` change below is what moved, and emitting a `move` for a
             message that did not move would tell every client to re-render it in a folder it is
             not in. */
        } else {
          await assertOrganizerRole(bridgeTx(tx), dialect(ctx.db), ctx.accountId, msg.mailboxId, {
            requireOrganizerFolders: true,
          });
          // scoped-by: msg is the account-scoped read above.
          await tx.insert(folderState).values({
            messageId: msg.id, accountId: ctx.accountId, desiredFolder: target, observedFolder: msg.observedFolder,
            lastSetBy: "us", reconcileStatus: "pending", conflict: false,
          }).onConflictDoUpdate({
            target: folderState.messageId,
            set: { desiredFolder: target, lastSetBy: "us", reconcileStatus: "pending", conflict: false, updatedAt: ctx.now() },
          });
          movedHere = true;
        }
      }

      let lastSeq = await recordChange(tx, { accountId: ctx.accountId, entityType: "approval", entityId: id, op: "update", meta: null });
      if (movedHere && msg && target) {
        lastSeq = await recordChange(tx, {
          accountId: ctx.accountId, entityType: "message", entityId: msg.id, op: "move",
          meta: { from: msg.observedFolder, to: target },
        });
      }

      // The learning door itself (`recordOn` only wraps it), so a reader of this order sees its row.
      if (msg && target) {
        await recordLearningSignal(bridgeTx(tx), ctx.accountId, {
          triggeringActionId: `approval:${id}`,
          kind: "approval",
          senderAddress: msg.fromAddress,
          destination: target,
          label,
        });
      }

      // Materialize the resolved ApprovalDTO INSIDE the tx (reads the uncommitted
      // status flip). The demotion pass + physical move below never touch the
      // `approvals` row, so this is the exact DTO the method returns.
      const materialized = await materializeApproval(asDb(bridgeTx(tx)), ctx.accountId, id);
      if (!materialized) throw new ServiceError("internal", 500, "approval vanished after decision");

      // Store the verbatim response IN this tx so a commit-then-crash retry
      // replays the SAME 200 — never re-flipping the approval (which, already
      // resolved, would otherwise 422). Inserted directly (services can't import packages/api).
      if (opts.idempotency) {
        const claimed = await claimIdempotencyKey(tx, {
          accountId: ctx.accountId,
          key: opts.idempotency.key,
          requestHash: opts.idempotency.requestHash,
          responseStatus: 200,
          responseJson: materialized,
          seq: Number(lastSeq),
          now: ctx.now(),
        });
        // A LOST claim = a concurrent same-key request committed first. Throwing rolls THIS
        // transaction back (effect included) and the caller replays the winner's response.
        if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
      }

      return materialized;
    });

    /* THE PROMOTION PASS, after the commit, on BOTH decisions: an approval can graduate the sender
       into a rule the person sees, pauses and removes (the visible undo), a rejection can demote one.
       A pass lost to a crash here is asked again by the pattern's next decision. */
    if (msg && target) {
      const pk = patternKeyFor({ senderAddress: msg.fromAddress, destination: target });
      if (pk) await this.promoteOrDemoteAfterCommit(ctx, pk);
    }

    // ── Physical IMAP move via the reconciler write-path, OUTSIDE the tx (step 3, idempotent) ──
    // Only when an adapter is injected. The serverless API path has none — the
    // folder_state row is left `pending` and the always-on worker drains it later.
    //
    // That last sentence is also the answer to a stale source locator, and it is why
    // `applyReconcileAction` defers one rather than throwing (see its header): the transaction
    // above wrote `desired_folder` + `reconcile_status: 'pending'` for this message, so a
    // deferred move is EXACTLY the adapter-less shape this path already ships and converges on.
    // Throwing turned it into a 500 over an approval that had committed — and the idempotency
    // claim stored the 200, so the retry replayed success for a request the user saw fail.
    /**
     * `movePending` gates the PHYSICAL move — the sharpest line in this file. Everything above
     * writes rows; this reaches the person's mail server, and on a mailbox another install
     * organizes it would be two organizers moving one person's mail, which the lease exists to
     * prevent. The transaction's refusal is not enough: this block reads `msg` and `target` from
     * BEFORE the transaction, so without the flag it would fire on exactly the path that decided
     * not to move anything. The request path returns a value rather than a boolean — a bare
     * `true` would read as "handled".
     */
    if (approve && msg && target && this.deps.adapter && movePending === null) {
      const repo = makeDrizzleRepo(bridgeTx(ctx.db));
      await applyReconcileAction(
        { repo, adapter: this.deps.adapter, accountId: ctx.accountId, mailboxId: "" },
        { messageId: msg.id, locator: msg.locator, state: { desiredFolder: target, observedFolder: msg.observedFolder, lastSetBy: "us" } },
        { type: "move", to: target },
      );
    }

    return dto;
  }

  /**
   * THE PASS AFTER THE DECISION COMMITTED. An erased account answers 410 as the seam does; any
   * other failure is logged and the person is answered their committed decision, because the
   * pattern's next decision asks the pass again.
   */
  private async promoteOrDemoteAfterCommit(ctx: ServiceContext, patternKey: string): Promise<void> {
    try {
      await this.learning.promoteOrDemote(ctx, patternKey);
    } catch (err) {
      if (err instanceof ServiceError && err.code === "account_erased") throw err;
      learningLog.warn("approval_learning_pass_failed", {
        accountId: ctx.accountId,
        err,
        reason: "the decision COMMITTED; only the promotion pass after it failed, and the "
          + "pattern's next decision asks it again",
      });
    }
  }
}

function extractFolder(payload: unknown): Destination | null {
  if (payload && typeof payload === "object" && "folder" in payload) {
    const f = (payload as { folder?: unknown }).folder;
    if (typeof f === "string") return f as Destination;
  }
  return null;
}

export function makeApprovalService(deps: ApprovalDeps): ApprovalService {
  return new ApprovalService(deps);
}
