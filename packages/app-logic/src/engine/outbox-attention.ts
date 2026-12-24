"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { OUTBOX_ATTENTION_DELAY_MS, quietOutboxChange, type QueuedChange } from "@ohmail/client-engine";
import { useBrowserOnline } from "../session/browser-online.js";
import { filingReports } from "./filing-report.js";
import { useAbandoned, useEngine } from "./context.js";

const NO_QUEUED: readonly QueuedChange[] = [];

/** The changes this browser holds that have not gone through yet, from the engine's own selector. */
function useQueued(): readonly QueuedChange[] {
  const engine = useEngine();
  return useSyncExternalStore(
    (cb) => engine.subscribe(cb),
    () => engine.queuedChanges(),
    () => NO_QUEUED,
  );
}

/** Changes that may need review after a lasting refusal or an unusually long online wait. */
export function useChangesNeedingAttention() {
  const online = useBrowserOnline();
  const [onlineSince, setOnlineSince] = useState<number | null>(() => (online ? Date.now() : null));
  const [, tick] = useState(0);
  useEffect(() => {
    setOnlineSince(online ? Date.now() : null);
  }, [online]);

  const reports = filingReports(useEngine());
  const reported = useSyncExternalStore(reports.subscribe, reports.snapshot, reports.snapshot);
  const abandoned = useAbandoned();
  // The engine publishes a rollback before resolving the press. Give the press this turn
  // to explain it before mounting a second notice, including for assistive technology.
  const [published, setPublished] = useState(abandoned);
  useEffect(() => {
    if (published === abandoned) return;
    const timer = setTimeout(() => setPublished(abandoned), 0);
    return () => clearTimeout(timer);
  }, [abandoned, published]);
  const queued = useQueued();
  const since = online && onlineSince !== null ? onlineSince + OUTBOX_ATTENTION_DELAY_MS : Infinity;
  const now = Date.now();
  const delayUntil = (change: QueuedChange) => Math.max(since, change.attentionAfter ?? Infinity);
  const relevant = queued.filter((change) => delayUntil(change) <= now);
  const next = queued.reduce((deadline, change) => {
    const at = delayUntil(change);
    return at > now ? Math.min(deadline, at) : deadline;
  }, Infinity);
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => tick((old) => old + 1), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next]);

  const failed = online ? abandoned.filter((change) => !change.superseded && !quietOutboxChange(change)) : [];
  const unreported = failed.filter((change) => {
    // The editor keeps these words as a new draft and says so, or that it could not.
    if (change.mutation.kind === "draft_save" && change.error.code === "draft_changed") return false;
    if (change.mutation.kind !== "move" && change.mutation.kind !== "triage_set") return true;
    if (reported.has(change.id)) return false;
    return published === abandoned || published.some((previous) => previous.id === change.id);
  });
  return {
    abandoned: failed,
    unreported,
    queued: relevant,
  };
}
