import { readPassProgress, type Tx } from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import { ServiceError } from "./errors.js";

// The merge has published a tombstone, even though the empty row remains
// until cleanup. Writers check in a fresh statement after locking the thread
// so a merge they waited for is visible under read committed.
export async function requireActiveThread(tx: Tx, accountId: string, subjectId: string) {
  if (dialect(tx).name !== "pg") return;
  const request = await readPassProgress(tx, { accountId, job: "thread_cleanup", subjectId });
  if (request.requestedAt) throw new ServiceError("not_found", 404, "thread not found");
}
