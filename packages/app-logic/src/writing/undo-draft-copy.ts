import type { OhmailEngine } from "@ohmail/client-engine";
import type { EngineDraft } from "@ohmail/wire";
import { localStorageDoor } from "../storage/durable.js";
import type { StorageScope } from "../storage/scope.js";
import { landedOf } from "./draft-creates.js";
import { readReplyMeta, replyMetaKey, writeReplyMeta, type ReplyEditorMeta } from "./mail-send.js";

const storage = localStorageDoor("reply.meta");
const undoLane = (key: string) => `undo-create:${key}`;

function undoKeys(scope: StorageScope): string[] {
  const prefix = replyMetaKey(undoLane(""), scope);
  return storage
    .keys()
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
}

export function keepUndoCopy(key: string, meta: ReplyEditorMeta, scope: StorageScope): true | undefined {
  if (Object.values(meta).some((part) => part !== undefined) && writeReplyMeta(undoLane(key), meta, scope))
    return true;
}

export function forgetUndoCopy(key: string, scope: StorageScope): void {
  writeReplyMeta(undoLane(key), {}, scope);
}

function bindUndoCopy(
  engine: OhmailEngine,
  key: string,
  receipt: NonNullable<ReturnType<typeof landedOf>>,
  scope: StorageScope,
  fallback?: ReplyEditorMeta,
): void {
  const row = engine.store.get<EngineDraft>("draft", receipt.id);
  if (!row) {
    if (engine.store.isTombstoned?.("draft", receipt.id)) releaseUndoCopy(engine, key, scope);
    return;
  }
  const meta = fallback ?? readReplyMeta(undoLane(key), scope);
  if (Object.keys(meta).length === 0) return;
  const lane = `draft:${row.id}`;
  // A later edit or metadata already kept for the row takes precedence.
  if (
    row.status !== "draft" ||
    (receipt.revision !== null && row.contentRevision != null && row.contentRevision !== receipt.revision) ||
    Object.keys(readReplyMeta(lane, scope)).length !== 0 ||
    writeReplyMeta(lane, meta, scope)
  ) {
    releaseUndoCopy(engine, key, scope);
  }
}

function releaseUndoCopy(engine: OhmailEngine, key: string, scope: StorageScope): void {
  forgetUndoCopy(key, scope);
  void engine.forgetDraftCreateReceipt(key).catch(() => undefined);
}

export function finishUndoCopy(
  engine: OhmailEngine,
  key: string,
  id: string,
  scope: StorageScope,
  meta: ReplyEditorMeta,
): void {
  bindUndoCopy(engine, key, landedOf(engine, key) ?? { id, revision: null }, scope, meta);
}

export function bindLandedUndoCopies(engine: OhmailEngine, scope: StorageScope): void {
  for (const key of undoKeys(scope)) {
    const receipt = landedOf(engine, key);
    if (receipt) bindUndoCopy(engine, key, receipt, scope);
  }
}

/** Older copies can have a server receipt but no local one. Resolve them independently of opening Drafts. */
export function recoverUndoCopies(engine: OhmailEngine, scope: StorageScope, current: () => boolean): void {
  for (const key of undoKeys(scope)) {
    const landed = landedOf(engine, key);
    if (landed) {
      bindUndoCopy(engine, key, landed, scope);
      continue;
    }
    void engine
      .draftCreatedBy(key)
      .then((receipt) => {
        if (receipt && current()) bindUndoCopy(engine, key, receipt, scope);
      })
      .catch(() => undefined);
  }
}

/** Ask about the selected draft independently of the background lookups by create key. */
export function recoverUndoCopyFor(
  engine: OhmailEngine,
  row: EngineDraft,
  scope: StorageScope,
  current: () => boolean,
): Promise<void> | undefined {
  if (row.status !== "draft" || row.pendingCreate) return;
  const keys = undoKeys(scope).filter((key) => !landedOf(engine, key));
  if (!keys.length) return;
  return engine.draftUndoCreateFor(row.id, keys)?.then((receipt) => {
    if (receipt && current())
      bindUndoCopy(engine, receipt.key, { id: row.id, revision: receipt.revision }, scope);
  });
}

export function readDraftEditorMeta(row: EngineDraft, scope: StorageScope): ReplyEditorMeta {
  return readReplyMeta(row.pendingCreate ? undoLane(row.pendingCreate) : `draft:${row.id}`, scope);
}
