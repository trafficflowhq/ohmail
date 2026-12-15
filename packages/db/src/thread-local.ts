import type { Tx } from "./change-log.js";
import { beginThreadWrite } from "./thread-write.js";

// SQLite serializes writers. Ingest still checks the transaction and the account,
// but never builds a reverse citation index or moves an existing conversation.
const held = new WeakMap<Tx, string>();

export async function lockThreadStructure(tx: Tx, accountId: string) {
  if (await beginThreadWrite(tx, accountId, held.get(tx))) held.set(tx, accountId);
}

export function assertThreadStructure(tx: Tx, accountId: string) {
  if (held.get(tx) !== accountId) throw new Error("Missing thread structure lock");
}

export const threadAnchorResolver = undefined;
export const mergeLockedThreads = undefined;
