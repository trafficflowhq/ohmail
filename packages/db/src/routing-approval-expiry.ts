import { and, eq, notExists, sql } from "drizzle-orm";
import { recordChanges, type LedgerTx, type Tx } from "./change-log.js";
import { fencedAccountWrite } from "./erasure-fence.js";
import { lockAccountRuleKeys } from "./rule-key.js";
import { approvals, routingDecisions } from "./schema-mail.js";

export const ROUTING_EXPIRY_BATCH = 50;

/** Expire legacy AI routing work and publish the changed rows in the same transaction. */
export async function expireRoutingApprovalsBatch(db: Tx, accountId: string, now: Date): Promise<boolean> {
  return fencedAccountWrite(db, { accountId }, async (tx) => {
    // The old approval action claims the same lock before updating either row.
    await lockAccountRuleKeys(tx, accountId);
    const pendingAI = and(
      eq(routingDecisions.accountId, accountId),
      eq(routingDecisions.inputProvenance, "ai"),
      eq(routingDecisions.status, "pending_approval"),
    );
    const pendingRouting = and(
      eq(approvals.accountId, accountId),
      eq(approvals.kind, "routing"),
      eq(approvals.status, "pending"),
    );

    const approvalBatch = tx
      .select({ id: sql<string>`${approvals.id}`.as("expiry_id") })
      .from(approvals)
      .innerJoin(routingDecisions, eq(routingDecisions.id, approvals.routingDecisionId))
      .where(and(pendingRouting, pendingAI))
      .orderBy(approvals.id)
      .limit(ROUTING_EXPIRY_BATCH)
      .as("approval_batch");
    const expiredApprovals = await tx
      .update(approvals)
      .set({ status: "expired", expiresAt: now, updatedAt: now })
      .from(approvalBatch)
      .where(and(pendingRouting, eq(approvals.id, approvalBatch.id)))
      .returning({ id: approvals.id });

    // A decision can have several approval rows. Keep it eligible until the last one is expired.
    const remainingApprovals = tx
      .select({ present: sql`1` })
      .from(approvals)
      .where(and(pendingRouting, eq(approvals.routingDecisionId, routingDecisions.id)));
    const decisionBatch = tx
      .select({ id: sql<string>`${routingDecisions.id}`.as("expiry_id") })
      .from(routingDecisions)
      .where(and(pendingAI, notExists(remainingApprovals)))
      .orderBy(routingDecisions.id)
      .limit(ROUTING_EXPIRY_BATCH)
      .as("decision_batch");
    const expiredDecisions = await tx
      .update(routingDecisions)
      .set({ status: "expired", updatedAt: now })
      .from(decisionBatch)
      .where(and(pendingAI, eq(routingDecisions.id, decisionBatch.id)))
      .returning({ id: routingDecisions.id });

    await recordChanges(tx as LedgerTx, [
      ...expiredApprovals.map(({ id }) => ({
        accountId,
        entityId: id,
        entityType: "approval" as const,
        op: "update" as const,
      })),
      ...expiredDecisions.map(({ id }) => ({
        accountId,
        entityId: id,
        entityType: "routing_decision" as const,
        op: "update" as const,
      })),
    ]);
    // A short batch on both tables has reached the end of this account's legacy queue.
    return expiredApprovals.length < ROUTING_EXPIRY_BATCH && expiredDecisions.length < ROUTING_EXPIRY_BATCH;
  });
}
