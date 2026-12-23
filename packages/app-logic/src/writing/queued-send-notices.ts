/**
 * WHICH COMPOSER PRESSED A SEND THAT WAITS: one record per waiting compose send, written at its first queued
 * answer. It says whose letter it was, so that the composer that pressed can end its own letter when another
 * tab, or the next start, delivers it. It is not a notice kept for later: a delivery ends the record. Only a
 * delivery with earlier words than the editor held is kept until that composer has shown it once.
 */
import { localStorageDoor } from "../storage/durable.js";

const receipts = localStorageDoor("send.receipts");
const NOTICE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function queuedSendNoticePrefix(notesKey: string): string {
  return `${notesKey}:queued:`;
}

type Delivery = "sent" | "earlier";
interface QueuedSend {
  composer: string;
  draftId?: string | null;
  fingerprint?: string | null;
}
type Receipt = QueuedSend &
  ({ delivery?: undefined } | { delivery: Delivery; expires: number; presented?: true });

function read(key: string): Receipt | null {
  try {
    const raw = receipts.get(key);
    if (raw === null) return null;
    const receipt = JSON.parse(raw) as Receipt | null;
    if (typeof receipt?.composer !== "string") return null;
    if (receipt.delivery !== undefined) {
      if (
        (receipt.delivery !== "sent" && receipt.delivery !== "earlier") ||
        typeof receipt.expires !== "number"
      )
        return null;
      if (receipt.expires <= Date.now()) {
        receipts.remove(key);
        return null;
      }
    }
    return receipt;
  } catch {
    return null;
  }
}

/** The original tab keeps the notice even if a different tab ends the queued send. */
export function rememberQueuedSend(
  notesKey: string,
  id: string,
  composer: string,
  draft?: { draftId: string | null; fingerprint: string | null },
): void {
  const key = queuedSendNoticePrefix(notesKey) + id;
  if (read(key) !== null) return;
  receipts.set(key, JSON.stringify({ composer, ...draft }));
}

export function finishQueuedSend(
  notesKey: string,
  id: string,
  outcome?: Delivery | "withdrawn",
): string | null {
  const key = queuedSendNoticePrefix(notesKey) + id;
  const receipt = read(key);
  if (receipt === null) return null;
  if (outcome === "withdrawn") {
    // A stale cancellation cannot take away a confirmed delivery.
    if (receipt.delivery === undefined) receipts.remove(key);
    return null;
  }
  if (outcome === undefined) receipts.remove(key);
  // The outbox can retry indefinitely. Start the notice's lifetime at confirmation.
  else if (receipt.delivery === undefined) {
    receipts.set(key, JSON.stringify({ ...receipt, delivery: outcome, expires: Date.now() + NOTICE_TTL_MS }));
  }
  return key;
}

export function takeQueuedSendNotices(
  notesKey: string,
  composer: string,
  say: (id: string, earlier: boolean) => void | false,
  changed?: string | null,
): void {
  const prefix = queuedSendNoticePrefix(notesKey);
  for (const key of changed ? [changed] : receipts.keys()) {
    if (!key.startsWith(prefix)) continue;
    const receipt = read(key);
    if (receipt?.composer !== composer || receipt.delivery === undefined || receipt.presented) continue;
    if (say(key.slice(prefix.length), receipt.delivery === "earlier") !== false) receipts.remove(key);
  }
}

export function markQueuedSendNoticePresented(notesKey: string, id: string): void {
  const key = queuedSendNoticePrefix(notesKey) + id;
  const receipt = read(key);
  if (receipt?.delivery && !receipt.presented)
    receipts.set(key, JSON.stringify({ ...receipt, presented: true }));
}

/** Whether this composer pressed Send on the exact words its mirror now shows as delivered. */
export function queuedSendForDraft(
  notesKey: string,
  composer: string,
  draftId: string,
  fingerprint: string | null,
): string | undefined {
  if (fingerprint === null) return;
  const prefix = queuedSendNoticePrefix(notesKey);
  for (const key of receipts.keys()) {
    if (!key.startsWith(prefix)) continue;
    const receipt = read(key);
    if (
      receipt?.composer === composer &&
      receipt.draftId === draftId &&
      receipt.fingerprint === fingerprint
    ) {
      return key.slice(prefix.length);
    }
  }
  return undefined;
}

export function ownsQueuedSend(notesKey: string, id: string, composer: string): boolean {
  return read(queuedSendNoticePrefix(notesKey) + id)?.composer === composer;
}
