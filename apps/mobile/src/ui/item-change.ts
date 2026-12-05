import type { World } from "../state/world";
import type { AbandonedMutation, QueuedChange } from "../state/live";

export type ItemChange = {
  id: string;
  key: string;
  queued: boolean;
  canRetry: boolean;
  superseded: boolean;
  reason: string;
};

function refusal(row: AbandonedMutation): ItemChange {
  return {
    id: row.id,
    key: row.key,
    queued: false,
    canRetry:
      !row.superseded && row.refusedCode !== "outbox_expired" && row.refusedCode !== "outbox_unknown_kind",
    superseded: row.superseded,
    reason: row.error.code && row.error.code !== "internal" ? row.error.message.trim() : "",
  };
}

export function changesForLetter(
  rows: readonly AbandonedMutation[] = [],
  ids: readonly string[],
  heldLetters?: (senderId: string) => readonly string[],
) {
  return rows
    .filter(({ mutation, retryable }) => {
      if (retryable) return false;
      if ("messageId" in mutation) return ids.includes(mutation.messageId);
      if (mutation.kind === "feed_mark_seen" && mutation.upToId && ids.includes(mutation.upToId)) return true;
      const many =
        mutation.kind === "screener_decide"
          ? (mutation.confirmedIds ?? heldLetters?.(mutation.senderId))
          : mutation.kind === "mark_seen" || mutation.kind === "feed_mark_seen"
            ? mutation.messageIds
            : undefined;
      return many?.some((id) => ids.includes(id));
    })
    .map(refusal);
}

export function letterChanges(world: Pick<World, "abandoned" | "screener">, ids: readonly string[]) {
  return changesForLetter(
    world.abandoned,
    ids,
    (senderId) =>
      world.screener.waiting.find((sender) => sender.id === senderId)?.held.map((letter) => letter.id) ?? [],
  );
}

export function changesForDraft(
  abandoned: readonly AbandonedMutation[] = [],
  queued: readonly QueuedChange[] = [],
  id: string,
): ItemChange[] {
  const failures = abandoned.filter(
    (row) => !row.retryable && row.mutation.kind === "draft_discard" && row.mutation.draftId === id,
  );
  const waiting = queued.filter(
    (row) => row.mutation.kind === "draft_discard" && row.mutation.draftId === id,
  );
  return [
    ...failures.map(refusal),
    ...waiting.map((row) => ({
      id: row.id,
      key: row.key,
      queued: true,
      canRetry: true,
      superseded: false,
      reason: "",
    })),
  ];
}
