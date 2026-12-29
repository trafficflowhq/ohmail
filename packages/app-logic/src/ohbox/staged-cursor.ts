/**
 * THE CURSOR FIRST, THE LETTER AFTER. A press on a row or a step of the walk shows its row as the cursor's in the
 * very next frame, and the selection itself (the address, the reading column, the read hold, the visit) follows once
 * that frame is painted: the person sees the row answer at once, whatever the letter costs to draw.
 *
 * Steps that come before the selection followed are one: only the last is selected, so a letter the cursor only
 * passed over is neither drawn in the reading column nor held nor read. While a step key is held down, the
 * selection waits for the key to rest, and the cursor runs down the list on its own.
 *
 * Any other key completes the selection first (`key`), in its own press, so a verb never acts on a letter the cursor
 * has left. Where the host hands no staging (a test under `act`, a host with no frames to paint), a selection
 * follows in the press itself, as it always did.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { revealInScroller } from "../lists/list-window.js";

/** What the host hands: how a selection is held back until a frame is painted, and how one is completed at once. */
export interface CursorStaging {
  /** Runs `run` once the next frame has been painted; answers how to call it off. */
  readonly afterPaint: (run: () => void) => () => void;
  /** Runs `run` after `ms` with no frame to wait for; answers how to call it off. */
  readonly after: (ms: number, run: () => void) => () => void;
  /** Runs `run` now and draws what it changed before it returns (a press that must find the selection made). */
  readonly now: (run: () => void) => void;
}

/** Which way a key walks: down, up, or not a step of the walk at all. */
export type Step = 1 | -1 | 0;

export interface StagedCursor {
  /** The letter the cursor shows ahead of the selection, or null while none is staged. */
  read(): string | null;
  subscribe(onChange: () => void): () => void;
  /** Show `id` as the cursor now, and run `commit` (the selection) once the frame is painted; the newest replaces. */
  stage(id: string, commit: () => void, step?: Step): void;
  /** A key went down: anything but another step the same way completes the staged selection first. */
  key(step: Step, repeat: boolean): void;
  /** A held step key came up: the selection it waited for follows with the next frame. */
  rest(): void;
  /** Complete the staged selection now. */
  flush(): void;
  /** Drop the staged selection unmade (the list went away under it). */
  drop(): void;
}

/** While a step key is held, how long the cursor rests on a row before its letter is selected. */
export const HELD_REST_MS = 140;

export function stagedCursor(staging: () => CursorStaging | null): StagedCursor {
  let id: string | null = null;
  let commit: (() => void) | null = null;
  let staged: Step = 0;
  let held = false;
  let cancel: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  const unschedule = () => {
    cancel?.();
    cancel = null;
  };
  /* The selection, then the cursor handed back to it: both land in the same render. */
  const complete = () => {
    unschedule();
    const run = commit;
    commit = null;
    staged = 0;
    try {
      run?.();
    } finally {
      id = null;
      emit();
    }
  };
  const schedule = (host: CursorStaging) => {
    unschedule();
    const off = held ? host.after(HELD_REST_MS, complete) : host.afterPaint(complete);
    /* A host that ran it at once has nothing left to call off. */
    if (commit !== null) cancel = off;
  };
  return {
    read: () => id,
    subscribe(onChange) {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    stage(next, run, step = 0) {
      const host = staging();
      if (host === null) {
        if (commit !== null) complete();
        run();
        return;
      }
      const waiting = cancel !== null;
      id = next;
      commit = run;
      staged = step;
      /* A step while one waits rides the frame already asked for, unless a held key now waits for its rest. */
      if (!waiting || held) schedule(host);
      emit();
    },
    key(step, repeat) {
      const wasHeld = held;
      held = repeat && step !== 0;
      if (commit === null) return;
      if (step === 0 || step !== staged) {
        const host = staging();
        if (host) host.now(complete);
        else complete();
      } else if (wasHeld && !held) {
        /* Let go of a held key: a step of the same way rides a frame, not the rest timer. */
        const host = staging();
        if (host) schedule(host);
      }
    },
    rest() {
      if (!held) return;
      held = false;
      const host = staging();
      if (commit !== null && host) schedule(host);
    },
    flush() {
      if (commit === null) return;
      const host = staging();
      if (host) host.now(complete);
      else complete();
    },
    drop() {
      unschedule();
      commit = null;
      staged = 0;
      if (id !== null) {
        id = null;
        emit();
      }
    },
  };
}

/** One staged cursor for the list's life, over the staging its host hands now; dropped with the list. */
export function useStagedCursor(
  staging: CursorStaging | null | undefined,
  items: readonly { readonly id: string }[],
): StagedCursor {
  const host = useRef(staging ?? null);
  host.current = staging ?? null;
  const [cursor] = useState(() => stagedCursor(() => host.current));
  useEffect(() => () => cursor.drop(), [cursor]);
  /* The staged row leaves the list before the paint that would open it: drop it, so nothing opens the missing item. */
  useLayoutEffect(() => {
    const at = cursor.read();
    if (at !== null && !items.some((m) => m.id === at)) cursor.drop();
  }, [cursor, items]);
  return cursor;
}

/** Reveal the staged row while the reader waits. A jump outside the window is finished when its row mounts. */
export function useStagedRowReveal(
  staged: StagedCursor | undefined,
  scroller: RefObject<HTMLElement | null>,
  find: (list: HTMLElement, id: string) => HTMLElement | null,
  mount: (id: string) => void,
): void {
  const pending = useRef<string | null>(null);
  const reveal = (seek: boolean) => {
    const id = pending.current;
    const list = scroller.current;
    if (id === null || list === null) return;
    const row = find(list, id);
    if (!row) {
      if (seek) mount(id);
      return;
    }
    pending.current = null;
    revealInScroller(list, row);
    const focused = list.ownerDocument.activeElement;
    if (focused?.parentElement === row) return;
    if (focused === list || (focused?.matches(".oh-row-open") && list.contains(focused)))
      row.querySelector<HTMLElement>(".oh-row-open")?.focus({ preventScroll: true });
  };
  const latest = useRef(reveal);
  useLayoutEffect(() => {
    latest.current = reveal;
    reveal(false);
  });
  useLayoutEffect(
    () =>
      staged?.subscribe(() => {
        pending.current = staged.read();
        latest.current(true);
      }),
    [staged],
  );
}
