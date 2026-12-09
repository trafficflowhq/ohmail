import { useEffect, type RefObject } from "react";
import { ROUTING_JOURNAL_TYPE, type MirrorStore } from "@ohmail/client-engine";
import type { DraftFromTextBody } from "@ohmail/wire";
import type { StorageScope } from "../storage/scope.js";
import type { DraftReplyControl, DraftReplyPhase, DraftVersions } from "./draft-reply-control.js";
import type { DraftPreview, DraftPurchase, DraftReplyRead, DraftReplyWire } from "./draft-reply-wire.js";
import { readReplyVersions, replyDraftKey } from "./mail-send.js";
import { isRichEmpty, type RichValue } from "./rich-text.js";
import { withReplyDraftWrite } from "./reply-draft-write.js";

export type ReplyPurchase =
  | { words?: undefined; fullConversation: boolean }
  | { words: DraftFromTextBody; fullConversation?: undefined };

export type ReplyPurchaseReceipt = ReplyPurchase & { key: string; at: number; row: string | null };

// Leave time for the retry to arrive before the server's idempotency receipt expires.
const REPLAY_MS = 24 * 60 * 60_000 - 60_000;

export function replyPurchaseJournal(
  store: MirrorStore,
  owner: StorageScope,
  messageId: string,
  row: string | null,
) {
  const lane = `draft-reply-purchase.${messageId}`;
  const type = ROUTING_JOURNAL_TYPE;
  const idOf = (boundRow: string | null) => JSON.stringify([owner, lane, boundRow]);
  const read = (boundRow: string | null) =>
    store.readPersistedLocal
      ? store.readPersistedLocal<ReplyPurchaseReceipt>(type, idOf(boundRow))
      : Promise.resolve(store.get<ReplyPurchaseReceipt>(type, idOf(boundRow)));
  const replayable = (receipt: ReplyPurchaseReceipt | undefined) => {
    if (!receipt) return undefined;
    const age = Date.now() - receipt.at;
    return age >= 0 && age < REPLAY_MS ? receipt : undefined;
  };
  const pending = async () => {
    const bound = replayable(await read(row));
    if (bound || row === null) return bound;
    // Autosave can bind the working row after the purchase started.
    return replayable(await read(null));
  };
  return {
    pending,
    begin: (requested: ReplyPurchase, key: string) =>
      withReplyDraftWrite(lane, owner, async () => {
        const replay = await pending();
        if (replay) return replay;
        // A key that might have expired must never be sent as a fresh purchase.
        if ((await read(row))?.key === key || (row !== null && (await read(null))?.key === key)) {
          throw new Error();
        }
        const receipt = { ...requested, key, row, at: Date.now() };
        await store.putLocal(type, idOf(row), receipt);
        return receipt;
      }),
    clear: (key: string) =>
      withReplyDraftWrite(lane, owner, async () => {
        const receipt = await read(row);
        const matching = receipt?.key === key ? receipt : row === null ? undefined : await read(null);
        if (matching?.key === key) {
          await store.commitLocal([], [{ type, id: idOf(matching.row) }]);
        }
      }),
  };
}

export async function readPaidReply(
  wire: DraftReplyWire,
  id: string,
  clear: () => Promise<void>,
  current: () => boolean,
): Promise<DraftReplyRead | null> {
  const draft = await wire.read(id).catch(async (error: unknown) => {
    if ((error as { status?: number } | null)?.status !== 404) throw error;
    await clear();
    return null;
  });
  if (!draft || !current()) return null;
  if (
    typeof draft.body !== "string" ||
    typeof draft.contentRevision !== "string" ||
    (typeof draft.createdAt === "string" && draft.createdAt !== draft.updatedAt)
  )
    throw new Error();
  return draft;
}

export async function settlePaidReply(
  wire: DraftReplyWire,
  purchase: DraftPurchase,
  draft: DraftReplyRead,
  messageId: string,
  owner: StorageScope,
  clear: () => Promise<void>,
): Promise<void> {
  if (wire.confirmReplyWords && !(await wire.confirmReplyWords(replyDraftKey(messageId, owner)))) {
    throw new Error();
  }
  if ("draftId" in purchase && draft.contentRevision !== undefined) {
    await wire.discardStoredProposal?.(purchase.draftId, draft.contentRevision);
  }
  await clear();
}

export function useReplayReplyPurchase({
  activeReply,
  store,
  owner,
  wire,
  phase,
  rowOf,
  isActive,
  io,
  triedRecovery,
  workingBody,
  press,
  pressText,
}: {
  activeReply?: string | null;
  store?: MirrorStore;
  owner?: StorageScope;
  wire: DraftReplyWire | "none";
  phase: DraftReplyPhase;
  rowOf?: (id: string) => string | null;
  isActive?: (id: string) => boolean;
  io: RefObject<{ busy: boolean }>;
  triedRecovery: RefObject<string | undefined>;
  workingBody?: (id: string, of: "reply") => RichValue;
  press: DraftReplyControl["press"];
  pressText: Exclude<DraftReplyControl["fromText"], "none">;
}): void {
  useEffect(() => {
    if (!io.current.busy) triedRecovery.current = undefined;
  }, [activeReply, io, triedRecovery]);
  useEffect(() => {
    if (!activeReply || !store || wire === "none" || !wire.discardStoredProposal || phase === "running")
      return;
    let current = true;
    const row = rowOf?.(activeReply) ?? null;
    void replyPurchaseJournal(store, owner ?? null, activeReply, row)
      .pending()
      .then((receipt) => {
        // Only one automatic replay per editor. The Draft button can still retry a failed replay.
        if (
          !current ||
          !receipt ||
          io.current.busy ||
          triedRecovery.current === receipt.key ||
          !isActive?.(activeReply)
        )
          return;
        const typed = workingBody?.(activeReply, "reply") ?? { text: "", html: "" };
        if (receipt.words === undefined) press(activeReply, typed, receipt.fullConversation, receipt.key);
        else pressText(activeReply, receipt.words.text, typed, receipt.words.fullConversation, receipt.key);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [
    activeReply,
    io,
    isActive,
    owner,
    phase,
    press,
    pressText,
    rowOf,
    store,
    triedRecovery,
    wire,
    workingBody,
  ]);
}

export function buyRecordedReply(
  wire: DraftReplyWire,
  id: string,
  receipt: ReplyPurchaseReceipt,
  preview: DraftPreview,
  owner?: StorageScope,
): Promise<DraftPurchase> {
  if (receipt.words === undefined) return wire.create(id, receipt.key, preview, receipt.fullConversation);
  if (wire.fromText === "none") throw new Error();
  return wire.fromText(receipt.words, receipt.key, preview, owner);
}

const NO_TEXT: RichValue = { text: "", html: "" };

export function purchaseVersions({
  id,
  owner,
  current,
  startedBody,
  landed,
  typed,
  replayed,
}: {
  id: string;
  owner: StorageScope;
  current: RichValue | undefined;
  startedBody: RichValue | undefined;
  landed: RichValue;
  typed: RichValue | null;
  replayed: boolean;
}): DraftVersions | undefined {
  const edited = current && (current.text !== startedBody?.text || current.html !== startedBody?.html);
  const kept = replayed ? readReplyVersions(id, owner) : undefined;
  if (
    current &&
    kept?.draft.text === landed.text &&
    kept.draft.html === landed.html &&
    kept[kept.shown].text === current.text &&
    kept[kept.shown].html === current.html
  )
    return kept;
  if (edited || replayed) return { yours: current ?? typed ?? NO_TEXT, draft: landed, shown: "yours" };
  return typed === null
    ? undefined
    : { yours: isRichEmpty(typed) ? NO_TEXT : typed, draft: landed, shown: "draft" };
}
