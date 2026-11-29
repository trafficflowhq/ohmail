import { INLINE_DRAFT_WRITE_TYPE, type MirrorStore } from "@ohmail/client-engine";
import type { StorageScope } from "../storage/scope.js";
import { composerLocks } from "./compose.js";
import { replyDraftKey } from "./mail-send.js";

export type ReplyDraftWrite =
  | { kind: "creating"; key: string; holds: string }
  | { kind: "saved"; id: string; holds: string; revision?: string }
  | { kind: "recovered"; id: string };

/** The lock orders the writers. The mirror transaction makes their receipts visible at handoff. */
export async function withReplyDraftWrite<T>(
  lane: string,
  scope: StorageScope,
  write: () => Promise<T>,
): Promise<T> {
  const locks = composerLocks();
  return locks === null ? write() : ((await locks.request(replyDraftKey(lane, scope), {}, write)) as T);
}

export function readReplyDraftWrite(
  store: MirrorStore,
  lane: string,
  scope: StorageScope,
): Promise<ReplyDraftWrite | undefined> {
  return (
    store.readPersistedLocal?.(INLINE_DRAFT_WRITE_TYPE, replyDraftKey(lane, scope)) ??
    Promise.resolve(undefined)
  );
}

export async function recordReplyDraftWrite(
  store: MirrorStore,
  lane: string,
  scope: StorageScope,
  receipt: ReplyDraftWrite | null,
): Promise<void> {
  if (!store.readPersistedLocal) return;
  const key = { type: INLINE_DRAFT_WRITE_TYPE, id: replyDraftKey(lane, scope) };
  await store.commitLocal(receipt ? [{ ...key, entity: receipt }] : [], receipt ? [] : [key]);
}
