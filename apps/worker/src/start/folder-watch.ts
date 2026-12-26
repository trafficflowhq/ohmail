import { FolderWatch, type FolderWatchOptions } from "@trafficflow/core/adapters/imap-notify";
import type { ImapAdapter } from "@trafficflow/core/adapters/imap";
import type { ImapConfig } from "@trafficflow/core/adapters/imap-types";
import { meter } from "../cost-meter.js";
import type { FolderWatchMode } from "../config.js";
import type { WorkerScope } from "./scope.js";

/**
 * How long after this mailbox's own write a notice for that folder counts as its echo. Dovecot
 * reports a write to every listening connection, ours included, within its notify delay (about a
 * second here); a change another device makes to the same folder inside this window waits for the
 * poll, exactly as every change did before the watch.
 */
export const OWN_WRITE_ECHO_MS = 5_000;

/** The folders one mailbox connection wrote to, by decoded server path, for the echo test. */
export class OwnWrites {
  private readonly at = new Map<string, number>();
  constructor(private readonly windowMs = OWN_WRITE_ECHO_MS, private readonly now: () => number = Date.now) {}

  readonly note = (path: string): void => {
    const now = this.now();
    this.at.set(key(path), now);
    if (this.at.size > 64) for (const [p, t] of this.at) if (now - t > this.windowMs) this.at.delete(p);
  };

  readonly recent = (path: string, at: number): boolean => {
    const k = key(path);
    const t = this.at.get(k);
    if (t === undefined) return false;
    // A write recorded after `at` is stale (the clock moved back): drop it, the notice is not an echo.
    if (t > at) this.at.delete(k);
    return t <= at && at - t <= this.windowMs;
  };
}

const key = (path: string) => (path.toUpperCase() === "INBOX" ? "INBOX" : path);

/**
 * The process's listening connections, at most `max` (`TF_FOLDER_WATCH_MAX`). A slot is held from a
 * watch's start to its close, its redials included, so a fleet that loses its server never dials
 * more than the cap; a watch that ends for good (NOTIFY refused, or missing on its own connection)
 * gives its slot back at once. A mailbox turned away keeps the poll and is counted in `folder_watch_skipped`
 * until it detaches; it is not promoted when a slot frees, the next attach takes the slot.
 */
export class FolderWatchSlots {
  private live = 0;
  constructor(readonly max: number) {}

  get held(): number {
    return this.live;
  }

  /** A slot, or `undefined` after counting the mailbox as turned away. Release exactly once. */
  take(): (() => void) | undefined {
    if (this.live >= this.max) {
      meter()?.folderSkipped(1);
      return undefined;
    }
    this.live++;
    return once(() => { this.live--; });
  }
}

const once = (fn: () => void) => {
  let done = false;
  return () => { if (!done) { done = true; fn(); } };
};

/**
 * Start the folder watch for one attached mailbox, or return `undefined` when it does not apply:
 * the switch is off, or the server lacks NOTIFY or CONDSTORE (Gmail, Microsoft and iCloud today; the
 * window's `capabilities.*.notify` counts who has both). `on` rings the mailbox's ordinary wake, and
 * the visit that follows is one full walk; `shadow` counts the same wake in `folder_wakes` and rings
 * nothing. Every connection event lands in the cost window. Past the process's cap the mailbox is
 * turned away (`folder_watch_skipped`). The returned function closes the connection and frees its
 * slot, or ends the turned-away count; detach and stop call it.
 */
export function startFolderWatch(
  scope: Pick<WorkerScope, "noteWake" | "kickCycle">,
  mode: FolderWatchMode,
  box: { mailboxId: string; adapter: ImapAdapter; config: ImapConfig; writes: OwnWrites },
  slots: FolderWatchSlots,
  tuning: Partial<Pick<FolderWatchOptions, "debounceMs" | "burst" | "refillMs" | "keepaliveMs" | "retryMs" | "maxRetryMs">> = {},
): (() => Promise<void>) | undefined {
  if (mode === "off") return undefined;
  const caps = box.adapter.workerCapabilities();
  if (!caps.notify || !caps.condstore) return undefined;
  const release = slots.take();
  if (!release) {
    const back = once(() => meter()?.folderSkipped(-1));
    return async () => { back(); };
  }
  const watch = new FolderWatch({
    ...tuning,
    config: box.config,
    ignore: (path) => box.adapter.isOrganizerRecordFolder(path),
    ownWrite: box.writes.recent,
    onChange: () => {
      meter()?.folder("wake");
      if (mode !== "on") return;
      scope.noteWake(box.mailboxId, "folder.notify");
      scope.kickCycle();
    },
    onEvent: (event) => {
      meter()?.folder(event);
      // The watch has ended for good (the server will not or cannot notify): its slot serves the next attach.
      if (event === "refused" || event === "unsupported") release();
    },
  });
  watch.start();
  return async () => {
    try { await watch.close(); } finally { release(); }
  };
}
