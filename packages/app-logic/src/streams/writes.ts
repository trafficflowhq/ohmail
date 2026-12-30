"use client";

/**
 * WHAT A STREAM WRITES (News, Receipts), moved from the web shell's open state word for word: the read rule's glances
 * batched into one mutation a pause (`readsSeenBatch`, `receiptsSeenBatch`), the leave's one anchored commit
 * (`commitFeedSeen`) and Mark all read with its true Undo (`markAllRead`).
 *
 * News's glances ride `feed_mark_seen` with ids only, never an anchor: the line holds still for the whole visit and
 * moves once, on the way out. Receipts' ride `mark_seen` as a glance. The leave drains the pending glances first, so
 * a departing visit's reads are on the wire before (and never instead of) the commit, and it sends nothing where it
 * would flip nothing and leave the line where it stands.
 */
import type { FeedView, WaterlineMeta } from "@ohmail/wire";
import { useMemo } from "react";
import { feedLineUndo, waterlineIdOf, type OhmailEngine } from "@ohmail/client-engine";
import type { ShellDispatch } from "../press/shell-dispatch.js";
import { createSeenBatcher } from "../reading/seen-batch.js";
import { markSeenOver } from "../reader/mark-seen.js";
import type { StreamLeaveCommit } from "./leave.js";

/** The sentence Mark all read says: how many it marked. */
export interface MarkAllWords {
  readonly done: (count: number) => string;
}

export interface StreamWrites {
  /** The read rule's glances: batched, one mutation a pause. */
  readonly markSeen: (ids: readonly string[]) => void;
  /** Mark one letter unread: its queued glance is withdrawn first, so the flush does not re-read it. */
  readonly markUnread: (id: string) => void;
  /** The leave's one anchored commit. */
  readonly onLeaveSeen: (commit: StreamLeaveCommit) => void;
  /** Mark all read: the unread ids with their Undo, then the line to the top of the pile. */
  readonly markAllRead: (ids: readonly string[], top: string | null) => void;
  /** Send the pending glances now (the tab going away, the place unmounting). */
  readonly flush: () => void;
}

export function useStreamWrites(
  engine: OhmailEngine,
  view: FeedView,
  { mutateAndReport, markAllRead }: Pick<ShellDispatch, "mutateAndReport" | "markAllRead">,
  words: MarkAllWords,
): StreamWrites {
  const batch = useMemo(
    () =>
      createSeenBatcher((ids) => {
        void mutateAndReport(
          view === "reads"
            ? { kind: "feed_mark_seen", view: "reads", messageIds: ids }
            : { kind: "mark_seen", messageIds: ids, unread: false, via: "glance" },
          null,
          engine,
        );
      }),
    [engine, view, mutateAndReport],
  );
  return useMemo((): StreamWrites => {
    // Mark unread rides the same seam as the batch, but it says the id itself — so the queued glance goes first.
    const markSeen = markSeenOver({ mutateAndReport });
    const lineAt = () => engine.read().get<WaterlineMeta>("view_meta", waterlineIdOf(view))?.newestSeenId;
    const onLeaveSeen = (commit: StreamLeaveCommit): void => {
      // The departing visit's pending glances go first.
      batch.flushNow();
      if (commit.messageIds.length === 0 && lineAt() === commit.upToId) return;
      void mutateAndReport(
        { kind: "feed_mark_seen", view, upToId: commit.upToId, messageIds: [...commit.messageIds] },
        null,
        engine,
      );
    };
    return {
      markSeen: (ids) => {
        for (const id of ids) batch.add(id);
      },
      markUnread: (id) => {
        batch.discard(id);
        void markSeen([id], true);
      },
      onLeaveSeen,
      /* The press clears both statements the place makes: the unread ids ride the chunked `mark_seen`, and the line
         commits to the top through the leave's own writer. Its Undo flips back exactly the ids this press flipped,
         then puts the line back as it stood before the press, so mail already read before it stays read. A later
         visit that moved the line on keeps it: the answer to this press may come after that visit. */
      markAllRead: (ids, top) => {
        if (ids.length > 0) {
          const stood = feedLineUndo(engine.read(), view);
          markAllRead(ids, words.done(ids.length), () => (top !== null && lineAt() === top ? stood : null));
        }
        if (top !== null) onLeaveSeen({ upToId: top, messageIds: [] });
      },
      flush: () => batch.flushNow(),
    };
  }, [batch, engine, view, mutateAndReport, markAllRead, words]);
}
