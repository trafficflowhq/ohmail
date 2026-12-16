import type { Tx } from "./change-log.js";
import { dialect } from "./dialect/index.js";
import { fenceErased, inTransactionHandle } from "./erasure-fence.js";

/** The phone and server both fence the account before attaching a letter. */
export async function beginThreadWrite(tx: Tx, accountId: string, held: string | undefined) {
  if (!inTransactionHandle(tx)) throw new Error("Thread structure lock requires a transaction");
  if (held === accountId) return false;
  if (held !== undefined) throw new Error("Cross-account structure lock");
  await fenceErased(tx, dialect(tx), { accountId });
  return true;
}
