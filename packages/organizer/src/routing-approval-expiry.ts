import { AccountErasedError, expireRoutingApprovalsBatch, type Tx } from "@trafficflow/db";

/** A completed or erased account can leave the worker's expiry walk. */
export async function expireRoutingApprovalsPass(db: Tx, accountId: string, now: Date): Promise<boolean> {
  try {
    return await expireRoutingApprovalsBatch(db, accountId, now);
  } catch (err) {
    if (err instanceof AccountErasedError) return true;
    throw err;
  }
}
