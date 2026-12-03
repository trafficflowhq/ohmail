"use client";

/**
 * THE LETTERS OHMAIL FILED TO SPAM FOR CLAIMING A COMPANY — the Screener's one quiet line (owner,
 * 2026-11-09). Read through the engine (`GET /screener/auto-filed`) at mount, after a Put back and
 * whenever Spam's letters change (the organizer filed one), never mirrored; only `impersonation` filings newer than this device's mark count. A visible review press records
 * the newest as seen on this device, and a refused storage keeps it for the session. Put back returns
 * letters to the Screener for good. One line per batch, no toast.
 */

import type { AutoFiledItemWire } from "@ohmail/wire";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { FOLDER_OF_VIEW, type OhmailEngine } from "@ohmail/client-engine";
import { durableSet } from "../storage/durable.js";
import { scopeSuffix, usePinnedScope, type StorageScope } from "../storage/scope.js";

/**
 * This device's mark, per account (`searchSortKey`'s keying): the newest filing it has acknowledged,
 * as its ISO instant. A timestamp, no mail in it, so it survives sign-out.
 */
export const IMPERSONATION_SEEN_PREFIX = "ohmail.screener.impersonationSeen.";
export const impersonationSeenKey = (scope: StorageScope): string =>
  `${IMPERSONATION_SEEN_PREFIX}${scopeSuffix(scope)}`;

export interface ImpersonationFiledNotice {
  /** The filings the line counts, newest first; while the review is open, the batch it opened on that are still filed. */
  items: AutoFiledItemWire[];
  /** The list is open (Review). */
  open: boolean;
  toggle: () => void;
  /** Closes the review, so a letter opened from it is not left behind the dialog. */
  close: () => void;
  /** A Put back is in flight; a second one is refused rather than queued. */
  busy: boolean;
  /** What the last Put back answered when it did not simply take the letters back. */
  said: "requested" | "failed" | null;
  putBack: (ids: readonly string[]) => void;
  /** Records the current filings as seen after the rendered notice receives a visible review press. */
  markSeen: () => void;
}

/** The device's mark, or `""` when there is none or storage cannot be read. */
export function readImpersonationSeen(scope: StorageScope): string {
  const key = impersonationSeenKey(scope);
  try {
    const v = (globalThis as { localStorage?: Storage }).localStorage?.getItem(key);
    return typeof v === "string" ? v : "";
  } catch {
    return "";
  }
}

/** The filings the line counts: impersonations filed after the mark (ISO instants compare as text). */
export function unseenImpersonations(items: readonly AutoFiledItemWire[], seen: string): AutoFiledItemWire[] {
  return items.filter((i) => i.why === "impersonation" && i.filedAt > seen);
}

function newestSeen(items: readonly AutoFiledItemWire[], seen: string): string {
  return items.reduce((mark, item) => (item.filedAt > mark ? item.filedAt : mark), seen);
}

/**
 * A mark of the letters on the Spam shelf, the fact its count follows: a filing changes it, so the
 * line asks again. Order-sensitive, which at worst asks once more than needed.
 */
export function spamLettersMark(rows: readonly { held: readonly { id: string }[] }[]): string {
  let n = 0;
  let h = 0x811c9dc5;
  for (const r of rows) {
    for (const m of r.held) {
      n++;
      for (let i = 0; i < m.id.length; i++) h = Math.imul(h ^ m.id.charCodeAt(i), 0x01000193);
      h = Math.imul(h ^ 0x2c, 0x01000193);
    }
  }
  return `${n}:${(h >>> 0).toString(36)}`;
}

/**
 * The proved Spam filings and the separate unacknowledged notice. Marking a notice seen does
 * not change how its mail arrived. `spamMark` is {@link spamLettersMark} of the Spam shelf.
 */
export function useImpersonationFiled(
  engine: OhmailEngine,
  blocked: boolean,
  spamMark: string,
  scope: StorageScope,
): { notice: ImpersonationFiledNotice | null; autoFiledSpam: ReadonlySet<string> } {
  const owner = useRef(usePinnedScope(scope));
  const [page, setPage] = useState<{ engine: OhmailEngine; items: AutoFiledItemWire[] } | null>(null);
  const items = page?.engine === engine ? page.items : null;
  const autoFiledSpam = useMemo(
    () => new Set(items?.filter((item) => item.to === FOLDER_OF_VIEW.spam).map((item) => item.messageId)),
    [items],
  );
  const [seen, setSeen] = useState<string>(() => readImpersonationSeen(owner.current));
  const [open, setOpen] = useState(false);
  // The batch the line announced, taken when the review opens: marking it seen empties `unseen`, and older filings
  // still in Spam are not this batch, so the review's count stays the line's.
  const [batch, setBatch] = useState<readonly string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<"requested" | "failed" | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // Asked at mount, after each Put back and on each Spam change; no memoized closure holds this frame.
  const [asked, ask] = useReducer((n: number) => n + 1, 0);
  // One read in the air; changes meanwhile coalesce into one more after it.
  const reading = useRef({ engine, busy: false, again: false });
  useEffect(() => {
    const r = reading.current;
    r.engine = engine;
    if (r.busy) {
      r.again = true;
      return;
    }
    const read = (): void => {
      const from = r.engine;
      r.busy = true;
      r.again = false;
      // A door that cannot say leaves the state alone: no render for an answer that changes nothing.
      void from
        .autoFiled()
        .then((page) => {
          if (alive.current && page !== null && r.engine === from)
            setPage({ engine: from, items: page.items });
        })
        .finally(() => {
          r.busy = false;
          if (r.again && alive.current) read();
        });
    };
    read();
  }, [engine, asked, spamMark]);

  const unseen = useMemo(
    () => (items === null || blocked ? [] : unseenImpersonations(items, seen)),
    [blocked, items, seen],
  );
  // An opened batch whose letters have all left Spam (put back, or moved elsewhere) is over: without
  // this the review would stay "open" on an empty batch and hide every later filing.
  const batchSpent =
    open && batch !== null && items !== null && !items.some((item) => batch.includes(item.messageId));
  useEffect(() => {
    if (!batchSpent) return;
    setOpen(false);
    setBatch(null);
  }, [batchSpent]);
  if (items === null || blocked) return { notice: null, autoFiledSpam };
  const shown =
    open && batch !== null && !batchSpent ? items.filter((item) => batch.includes(item.messageId)) : unseen;
  if (shown.length === 0) return { notice: null, autoFiledSpam };

  const putBack = (ids: readonly string[]): void => {
    if (busy) return;
    setBusy(true);
    setSaid(null);
    void engine
      .putBackAutoFiled(ids)
      .then((r) => {
        if (!alive.current) return;
        if (r.putBack.length === 0 && r.requested.length > 0) setSaid("requested");
        ask();
      })
      .catch(() => {
        if (alive.current) setSaid("failed");
      })
      .finally(() => {
        if (alive.current) setBusy(false);
      });
  };
  const close = (): void => {
    setOpen(false);
    setBatch(null);
  };
  const toggle = (): void => {
    if (open) return close();
    setBatch(unseen.map((item) => item.messageId));
    setOpen(true);
  };
  const markSeen = (): void => {
    const newest = newestSeen(unseen, seen);
    setSeen(newest);
    durableSet(impersonationSeenKey(owner.current), newest, "screener.impersonationSeen");
  };
  return {
    autoFiledSpam,
    notice: { items: shown, open, toggle, close, busy, said, putBack, markSeen },
  };
}
