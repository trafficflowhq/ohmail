/** A revision-bound discard stays undoable for its original window, including across a page reload. */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { PressVerdict } from "@ohmail/client-engine";
import { durableSessionGet, durableSessionRemove, durableSessionSet } from "@ohmail/client-engine/durable";
import { UNDO_MS } from "../press/undo-window.js";
import type { UndoToastFn } from "../press/undo-door.js";
import type { EngineDraft } from "@ohmail/wire";
import {
  draftChanged,
  isHeld,
  type DiscardRefusal,
  type DraftDiscardTarget,
  type DraftsDoor,
} from "./door.js";
import { useStableCallback } from "../press/stable-callback.js";
import { browserOnlineNow } from "../session/browser-online.js";
import { sayVerdict } from "./discard-verdict.js";
import { scopeMayMount, usePinnedScope, type StorageScope } from "../storage/scope.js";

/** The sentences the window raises, in the place's words. */
export interface DiscardWords {
  readonly discarded: string;
  readonly pending?: string;
  readonly settled?: string;
  readonly undo: string;
  readonly changed: string;
  readonly unsupported: string;
  /** The waiting send was taken back and the row is gone. */
  readonly notSent: string;
  /** The server said no: its sentence, or none. */
  readonly refused: (reason: string | null) => string;
  /** The delete waits for this client's next try, or for the install that organizes the mailbox. */
  readonly queued: (wait: "retry" | "organizer") => string;
}

export interface DiscardWindow {
  /** Rows a Discard hides while its window is open, and after while the server answers. */
  readonly hidden: ReadonlySet<string>;
  discard(id: string): void;
  readonly refusal: DiscardRefusal | null;
}

export interface DiscardIntent {
  readonly shown: DraftDiscardTarget | undefined;
  readonly until: number;
  readonly withdrew: boolean;
  readonly pending: boolean;
}

const committing = new Set<string>();
const finished = new EventTarget();
const commitKey = (key: string, id: string) => JSON.stringify([key, id]);

export function draftDiscardKey(scope: StorageScope): string {
  if (!scopeMayMount(scope)) throw new Error("Draft discard has no owner");
  return `ohmail.drafts.discard.${scope}`;
}

interface Open extends DiscardIntent {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly ends: AbortController;
}

function readIntents(key: string): DiscardIntent[] {
  try {
    const stored: unknown = JSON.parse(durableSessionGet(key) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.filter(
      (intent): intent is DiscardIntent =>
        intent?.shown &&
        typeof intent.shown.id === "string" &&
        typeof intent.shown.updatedAt === "string" &&
        (intent.shown.contentRevision === undefined || typeof intent.shown.contentRevision === "string") &&
        (intent.shown.pendingCreate === undefined || typeof intent.shown.pendingCreate === "string") &&
        (intent.shown.saveTicket === undefined || typeof intent.shown.saveTicket === "string") &&
        typeof intent.until === "number" &&
        Number.isFinite(intent.until) &&
        typeof intent.withdrew === "boolean" &&
        typeof intent.pending === "boolean",
    );
  } catch {
    return [];
  }
}

function writeIntent(key: string | null, id: string, intent?: DiscardIntent): void {
  if (key === null) return;
  const intents = readIntents(key).filter((entry) => entry.shown?.id !== id);
  if (intent?.shown) intents.push(intent);
  if (intents.length > 0) durableSessionSet(key, JSON.stringify(intents), "drafts.discard");
  else durableSessionRemove(key, "drafts.discard");
}

/** A page read anew (or gone back to) goes on with the stored discards; a page OPENED from another
 * holds a copy of the session's storage, whose timers would discard behind the opener's Undo. */
export function pageWasReadAnew(): boolean {
  if (typeof performance.getEntriesByType !== "function") return true;
  const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  return entry?.type !== "navigate" && entry?.type !== "prerender";
}
/** The copies an opened page has cleared; a discard written on the page after that is its own. */
const copiesCleared = new Set<string>();

function useHiddenDrafts(mounted: RefObject<AbortController | null>, key: string | null, door: DraftsDoor) {
  const [pressed, setPressed] = useState(() => {
    const stored = key && (copiesCleared.has(key) || pageWasReadAnew()) ? readIntents(key) : [];
    return new Map(stored.map(({ shown }) => [shown!.id, shown!.pendingCreate] as const));
  });
  const show = useStableCallback((id: string, on: boolean, create?: string) => {
    if (!mounted.current) return;
    setPressed((prev) => {
      if (prev.has(id) === on) return prev;
      const next = new Map(prev);
      if (on) next.set(id, create);
      else next.delete(id);
      return next;
    });
  });
  const hidden = new Set(pressed.keys());
  for (const create of pressed.values()) {
    const id = create && door.createdDraftId?.(create);
    if (id) hidden.add(id);
  }
  // A commit started before leaving Drafts can finish after a new seat mounted.
  useEffect(() => {
    if (!key) return;
    const release = (event: Event) => show((event as CustomEvent<string>).detail, false);
    finished.addEventListener(key, release);
    return () => finished.removeEventListener(key, release);
  }, [key, show]);
  return { hidden, show };
}

function changedSincePress(
  shown: DraftDiscardTarget | undefined,
  current: EngineDraft | undefined,
  door: DraftsDoor,
) {
  if (!shown || !current) return false;
  const ticket = shown.saveTicket;
  if (ticket && door.saving?.(current) === ticket) return false;
  const saved = ticket ? door.saved?.(shown.id, ticket) : undefined;
  return draftChanged(saved ?? shown, current);
}

export function useDiscardWindow(
  door: DraftsDoor,
  report: UndoToastFn,
  words: DiscardWords,
  drafts: readonly EngineDraft[],
  scope: StorageScope = null,
  ready = true,
): DiscardWindow {
  const pinned = usePinnedScope(scope);
  const key = scopeMayMount(pinned) ? draftDiscardKey(pinned) : null;
  const [refusal, setRefusal] = useState<DiscardRefusal | null>(null);
  const open = useRef(new Map<string, Open>());
  const mounted = useRef<AbortController | null>(null);
  const { hidden, show } = useHiddenDrafts(mounted, key, door);

  const close = useStableCallback((id: string) => {
    const held = open.current.get(id);
    if (!held) return;
    open.current.delete(id);
    clearTimeout(held.timer);
    held.ends.abort();
    return held;
  });

  const currentRow = (id: string) => drafts.find((d) => d.id === id);
  const keepChanged = (id: string) => {
    close(id);
    writeIntent(key, id);
    show(id, false);
    report(words.changed);
  };

  const commit = useStableCallback((id: string, leaving = false) => {
    const held = open.current.get(id);
    if (!held || (!ready && held.shown && !currentRow(id) && !leaving)) return;
    if (changedSincePress(held.shown, currentRow(id), door)) return keepChanged(id);
    close(id);
    const claimed = key === null ? null : commitKey(key, id);
    if (claimed !== null) committing.add(claimed);
    void door
      .discard(id, held.shown)
      .catch((): PressVerdict => ({ kind: "refused", refusal: undefined }))
      .then((verdict) => {
        if (claimed !== null) committing.delete(claimed);
        writeIntent(key, id);
        if (key && verdict.kind !== "applied" && verdict.kind !== "settled")
          finished.dispatchEvent(new CustomEvent(key, { detail: id }));
        if (verdict.kind === "blocked") {
          show(id, false);
          if (mounted.current) setRefusal({ draftId: id, why: verdict.why, at: Date.now() });
          return;
        }
        if (verdict.kind === "changed") return keepChanged(id);
        if (verdict.kind === "settled") {
          if (words.settled) report(words.settled);
          return;
        }
        if (verdict.kind === "silent" || (verdict.kind === "queued" && held.shown)) show(id, false);
        sayVerdict(verdict, held, words, report, (on) => show(id, on));
      });
  });

  const undo = useStableCallback((id: string) => {
    const held = open.current.get(id);
    if (!held) return;
    if (Date.now() >= held.until) {
      commit(id);
      return;
    }
    close(id);
    writeIntent(key, id);
    show(id, false);
  });

  const arm = useStableCallback((id: string, intent: DiscardIntent) => {
    if (open.current.has(id) || (key !== null && committing.has(commitKey(key, id)))) return;
    if (changedSincePress(intent.shown, currentRow(id), door)) return keepChanged(id);
    const ends = new AbortController();
    const remaining = Math.max(0, intent.until - Date.now());
    const timer = setTimeout(() => commit(id), remaining);
    open.current.set(id, { ...intent, timer, ends });
    show(id, true, intent.shown?.pendingCreate);
    if (remaining === 0) return;
    report(intent.pending ? (words.pending ?? words.discarded) : words.discarded, {
      undo: true,
      action: words.undo,
      onAction: () => undo(id),
      // Nothing is sent yet, so `z` ends the window where it stands; a second run finds the draft gone.
      atOnce: () => undo(id),
      duration: remaining,
      actionDeadline: intent.until,
      signal: ends.signal,
    });
  });

  const discard = useAskDiscard({ open, mounted, door, currentRow, report, words, setRefusal, key, arm });
  useDiscardLifetime({ open, mounted, key, arm, close, commit });

  useEffect(() => {
    for (const [id, held] of open.current) {
      if (changedSincePress(held.shown, currentRow(id), door)) keepChanged(id);
      else if (Date.now() >= held.until) commit(id);
    }
  });

  return { hidden, discard, refusal };
}

interface DiscardLifetime {
  open: RefObject<Map<string, Open>>;
  mounted: RefObject<AbortController | null>;
  key: string | null;
  arm: (id: string, intent: DiscardIntent) => void;
}

function useAskDiscard({
  open,
  mounted,
  key,
  arm,
  door,
  currentRow,
  report,
  words,
  setRefusal,
}: DiscardLifetime & {
  door: DraftsDoor;
  currentRow: (id: string) => EngineDraft | undefined;
  report: UndoToastFn;
  words: DiscardWords;
  setRefusal: (refusal: DiscardRefusal) => void;
}) {
  const asking = useRef(new Set<string>());
  return useStableCallback((id: string) => {
    if (
      open.current.has(id) ||
      asking.current.has(id) ||
      (key !== null && committing.has(commitKey(key, id)))
    )
      return;
    const row = currentRow(id);
    const shown = row && {
      id,
      updatedAt: row.updatedAt,
      contentRevision: row.contentRevision,
      pendingCreate: row.pendingCreate,
      saveTicket: door.saving?.(row),
    };
    const decision = door.decide(id);
    if (decision.kind === "refuse") {
      setRefusal({ draftId: id, why: decision.why, at: Date.now() });
      return;
    }
    const frame = mounted.current;
    asking.current.add(id);
    void door
      .withdrawWaiting(id)
      .catch(() => "unknown" as const)
      .then((answer) => {
        asking.current.delete(id);
        if (!frame || frame.signal.aborted) return;
        if (answer === "already_sent" || answer === "unknown") {
          setRefusal({
            draftId: id,
            why: answer === "already_sent" ? "still-sending" : "cancel-unknown",
            at: Date.now(),
          });
          return;
        }
        if (answer === "placeholder-withdrawn") {
          report(words.notSent);
          return;
        }
        const intent = {
          shown,
          until: Date.now() + UNDO_MS,
          withdrew: answer === "withdrawn",
          pending:
            words.pending !== undefined && (!browserOnlineNow() || (row !== undefined && isHeld(door, row))),
        };
        writeIntent(key, id, intent);
        arm(id, intent);
      });
  });
}

function useDiscardLifetime({
  open,
  mounted,
  key,
  arm,
  close,
  commit,
}: DiscardLifetime & {
  close: (id: string) => void;
  commit: (id: string, leaving: boolean) => void;
}) {
  useLayoutEffect(() => {
    const frame = new AbortController();
    mounted.current = frame;
    const windows = open.current;
    let reloading = false;
    const pagehide = (event: PageTransitionEvent) => {
      reloading = !event.persisted;
    };
    globalThis.addEventListener("pagehide", pagehide);
    // Defer restoration past effect setup so a discarded mount cannot consume a stored intent.
    if (key !== null)
      queueMicrotask(() => {
        if (frame.signal.aborted) return;
        // An opened page holds a copy of the opener's waiting discards; it takes no part in them.
        if (!pageWasReadAnew() && !copiesCleared.has(key)) {
          copiesCleared.add(key);
          durableSessionRemove(key, "drafts.discard");
        } else for (const intent of readIntents(key)) arm(intent.shown!.id, intent);
      });
    return () => {
      globalThis.removeEventListener("pagehide", pagehide);
      frame.abort();
      mounted.current = null;
      for (const id of [...windows.keys()])
        if (reloading && key !== null) close(id);
        else commit(id, true);
    };
  }, [arm, close, commit, key, mounted, open]);
}
