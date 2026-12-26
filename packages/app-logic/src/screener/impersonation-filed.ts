"use client";

/** Recent impersonation filings can be reviewed from the Screener. */
import type { AutoFiledItemWire } from "@ohmail/wire";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { FOLDER_OF_VIEW, type OhmailEngine } from "@ohmail/client-engine";
import { localStorageDoor } from "../storage/durable.js";
import { scopeSuffix, usePinnedScope, type StorageScope } from "../storage/scope.js";

const NOTICE_MAX_AGE = 24 * 60 * 60 * 1000;
const NOTICE_DWELL = 6000;
const storage = localStorageDoor("screener.impersonationSeen");
const expiresAt = (item: AutoFiledItemWire): number => Date.parse(item.filedAt) + NOTICE_MAX_AGE;

/** This device's acknowledgement, per account. */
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
  /** The badge count, independent of the batch still open for review. */
  lineCount: number;
  /** Starts the dwell and remembers the letters once the badge is visible. */
  present: () => void;
  /** Keeps the notice available while its review button has focus. */
  hold: (focused: boolean) => void;
  /** Ends the display window when the list leaves. */
  leave: () => void;
}

interface SeenFilings {
  through: string;
  letters: Record<string, number>;
}

export function readImpersonationSeen(scope: StorageScope): SeenFilings {
  try {
    const stored = storage.get(impersonationSeenKey(scope)) ?? "";
    if (stored.startsWith("{")) {
      const { through, letters } = JSON.parse(stored) as SeenFilings;
      if (typeof through === "string" && letters && typeof letters === "object") return { through, letters };
      return { through: "", letters: {} };
    }
    // Earlier installs saved only a filing timestamp.
    return { through: stored, letters: {} };
  } catch {
    return { through: "", letters: {} };
  }
}

export function unseenImpersonations(
  items: readonly AutoFiledItemWire[],
  seen: SeenFilings,
): AutoFiledItemWire[] {
  return items.filter((item) => item.filedAt > seen.through && !Object.hasOwn(seen.letters, item.messageId));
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

/** Read again after a put back or Spam change, coalescing changes during a pending read. */
function useAutoFiledPage(engine: OhmailEngine, spamMark: string) {
  const [page, setPage] = useState<{ engine: OhmailEngine; items: AutoFiledItemWire[] } | null>(null);
  const items = page?.engine === engine ? page.items : null;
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

  return { items, ask, alive };
}

function useFilingLine(recent: AutoFiledItemWire[], unseen: AutoFiledItemWire[], now: number) {
  const [dwell, setDwell] = useState<ReadonlyMap<string, number>>(() => new Map());
  // The moment the review button took focus, if it has; only deadlines after it are frozen.
  const [focusedAt, setFocusedAt] = useState<number | null>(null);
  const [, advanceClock] = useReducer((n: number) => n + 1, 0);
  const hold = useCallback(
    (focused: boolean) => setFocusedAt((current) => (focused ? (current ?? Date.now()) : null)),
    [],
  );
  const leave = useCallback(() => {
    hold(false);
    setDwell((current) => (current.size ? new Map() : current));
  }, [hold]);
  const dwellUntil = (item: AutoFiledItemWire): number => {
    const until = dwell.get(item.messageId);
    if (until === undefined) return 0;
    return focusedAt !== null && until > focusedAt ? Infinity : until;
  };
  const line = recent.filter((item) => dwellUntil(item) > now || unseen.includes(item));
  const deadline = Math.min(
    ...line.map((item) => {
      const until = dwellUntil(item);
      return Math.min(expiresAt(item), until > now ? until : Infinity);
    }),
  );
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    const timer = setTimeout(advanceClock, Math.max(0, deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [deadline]);

  const start = (items: AutoFiledItemWire[], visibleAt: number): void => {
    setDwell((current) => {
      const next = new Map([...current].filter(([, until]) => until > (focusedAt ?? visibleAt)));
      for (const item of items) next.set(item.messageId, visibleAt + NOTICE_DWELL);
      return next;
    });
  };
  return { line, start, hold, leave };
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
  const { items, ask, alive } = useAutoFiledPage(engine, spamMark);
  const autoFiledSpam = useMemo(
    () => new Set(items?.filter((item) => item.to === FOLDER_OF_VIEW.spam).map((item) => item.messageId)),
    [items],
  );
  const [seen, setSeen] = useState(() => readImpersonationSeen(owner.current));
  const [open, setOpen] = useState(false);
  // Keep the reviewed batch available while its dialog is open.
  const [batch, setBatch] = useState<readonly string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<"requested" | "failed" | null>(null);

  const now = Date.now();
  const recent =
    items === null || blocked || open
      ? []
      : items.filter(
          (item) => item.why === "impersonation" && item.to === FOLDER_OF_VIEW.spam && expiresAt(item) > now,
        );
  const unseen = unseenImpersonations(recent, seen);
  const { line, start, hold, leave } = useFilingLine(recent, unseen, now);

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
  const shown = open && batch !== null ? items.filter((item) => batch.includes(item.messageId)) : line;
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
    leave();
    setBatch(line.map((item) => item.messageId));
    setOpen(true);
  };
  const present = (): void => {
    const visibleAt = Date.now();
    const fresh = unseen.filter((item) => expiresAt(item) > visibleAt);
    if (fresh.length === 0) return;
    const saved = readImpersonationSeen(owner.current);
    const letters = Object.fromEntries(
      Object.entries({ ...seen.letters, ...saved.letters }).filter(([, until]) => until > visibleAt),
    );
    for (const item of fresh) letters[item.messageId] = expiresAt(item);
    const next = { through: seen.through > saved.through ? seen.through : saved.through, letters };
    setSeen(next);
    start(fresh, visibleAt);
    storage.set(impersonationSeenKey(owner.current), JSON.stringify(next));
  };
  return {
    autoFiledSpam,
    notice: {
      items: shown,
      open,
      toggle,
      close,
      busy,
      said,
      putBack,
      lineCount: line.length,
      present,
      hold,
      leave,
    },
  };
}
