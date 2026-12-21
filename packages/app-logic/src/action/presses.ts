/**
 * Action's presses on a letter use stamped settlements. Done and its read change commit together.
 * Move to the origin and Not action take the lift off this device while the server answers.
 *
 * - Done marks the letter read and writes `done`: it files under Earlier. Undo reopens it and marks it unread.
 * - Not action takes the letter off at once and asks the server, which excludes the sender's address and returns
 *   every standing Action letter of it; all of them leave here, under one report and one Undo.
 *
 * A refused press puts everything back and says so. To Ohbox is the shipped Move › Ohbox and is not here.
 */
import type { EngineMessage } from "@ohmail/wire";
import type { ShellDispatch } from "../press/shell-dispatch.js";
import type { UndoToastFn } from "../press/undo-door.js";
import { UNDO_MS } from "../press/undo-window.js";
import type { ActionEdit, ActionSettings } from "./wire.js";

export interface ActionPressWords {
  readonly done: string;
  readonly undo: string;
  readonly failed: string;
  readonly refused: string;
  /** "<Sender> · <Place>": the letter went back to where it came from. */
  readonly returned: (sender: string, place: string) => string;
}

export interface ActionPressParts {
  /** Takes a lift off on this device at once (`true`), or puts it back (`false`). */
  readonly settle: (ids: readonly string[], settled: boolean) => void;
  readonly change: (edit: ActionEdit) => Promise<ActionSettings>;
  /** The press seam's report: an offer raised with `undo` is the one `z` takes back. */
  readonly report: UndoToastFn;
  readonly reserveUndo?: ShellDispatch["reserveUndo"];
  readonly words: ActionPressWords;
  /** The sender as a row names them, and the place a letter came from, as a word. */
  readonly sender: (m: EngineMessage) => string;
  readonly origin: (m: EngineMessage) => string;
}

export interface ActionPresses {
  readonly done: (m: EngineMessage, update?: (settledAt: string | null) => void) => void;
  readonly notAction: (m: EngineMessage) => void;
  readonly moveToOrigin: (m: EngineMessage) => void;
}

const reportWithUndo = (report: UndoToastFn, said: string, undo: string, onAction: () => void): void =>
  report(said, { undo: true, action: undo, onAction, duration: UNDO_MS });

export function actionPresses(parts: ActionPressParts): ActionPresses {
  const { settle, change, report, words } = parts;
  const failed = () => report(words.failed);
  const reopen = async (id: string, settledAt: string) => {
    const view = await change({ kind: "reopen", messageId: id, settledAt });
    if (!view.returned?.ids.includes(id)) failed();
    return view.returned?.ids ?? [];
  };
  const done: ActionPresses["done"] = (m, update) => {
    const reservation = parts.reserveUndo?.();
    const refused = () => {
      reservation?.drop();
      update?.(null);
      failed();
    };
    void change({ kind: "resolve", messageId: m.id, outcome: "done" }).then((view) => {
      const { resolved, settledAt } = view;
      if (resolved !== true || !settledAt) return refused();
      update?.(settledAt);
      report(words.done, {
        undo: true,
        action: words.undo,
        duration: UNDO_MS,
        claim: reservation?.claim,
        signal: reservation?.signal,
        onAction: () => {
          void reopen(m.id, settledAt).then((ids) => {
            if (ids.includes(m.id)) update?.(null);
          }, failed);
        },
      });
    }, refused);
  };
  const moveToOrigin = (m: EngineMessage): void => {
    settle([m.id], true);
    const refused = () => {
      settle([m.id], false);
      failed();
    };
    void change({ kind: "resolve", messageId: m.id, outcome: "moved" }).then((view) => {
      const { resolved, settledAt } = view;
      if (resolved !== true || !settledAt) {
        refused();
        return;
      }
      reportWithUndo(report, words.returned(parts.sender(m), parts.origin(m)), words.undo, () => {
        void reopen(m.id, settledAt).then((ids) => settle(ids, false), failed);
      });
    }, refused);
  };
  const notAction = (m: EngineMessage): void => {
    settle([m.id], true);
    const said = words.returned(parts.sender(m), parts.origin(m));
    void change({ kind: "resolve", messageId: m.id, outcome: "not_action" }).then(
      (view) => {
        const { resolved, settledAt, returned } = view;
        if (resolved !== true || !settledAt) {
          settle([m.id], false);
          report(resolved === false ? words.refused : words.failed);
          return;
        }
        const ids = returned?.ids ?? [m.id];
        settle(ids, true);
        reportWithUndo(report, said, words.undo, () => {
          void reopen(m.id, settledAt).then((back) => {
            if (back.length) settle(back, false);
          }, failed);
        });
      },
      () => {
        settle([m.id], false);
        failed();
      },
    );
  };
  return { done, notAction, moveToOrigin };
}

/** What Settings' presses on Action are made of: its one change at a time, the device's settle, and its report. */
export interface ActionSettingsParts {
  /** One change at a time: `after` runs once the server answered. */
  readonly change: (edit: ActionEdit, after?: (next: ActionSettings) => void) => void;
  readonly settle: (ids: readonly string[], settled: boolean) => void;
  /** The letters in Action at the press. */
  readonly standing: () => readonly string[];
  /** A sentence, with one Undo where it is handed one. */
  readonly report: (said: string, undo?: () => void, signal?: AbortSignal) => void;
  /** Shared across renders of this sheet. */
  readonly offReport?: { current: AbortController | null };
  readonly words: {
    /** "<n> · back to <places>". */
    readonly off: (count: number, places: readonly string[]) => string;
    readonly excluded: string;
    readonly removed: string;
  };
}

export interface ActionSettingsPresses {
  /** The switch. Off sends every letter in Action back at once here; its Undo turns it on with every letter. */
  readonly turn: (enabled: boolean) => void;
  /** A sender by hand: its letters in Action go back at once; Undo checks it again and brings them back. */
  readonly exclude: (value: string, after?: () => void) => void;
  /** Remove just this entry. A parent domain can still exclude the sender. */
  readonly include: (value: string) => void;
}

export function actionSettingsPresses(parts: ActionSettingsParts): ActionSettingsPresses {
  const { change, settle, standing, report, words, offReport = { current: null } } = parts;
  const settleLocal = (next: ActionSettings, local: ReadonlySet<string>) => {
    const ids = next.returned?.ids.filter((id) => local.has(id)) ?? [];
    if (ids.length) settle(ids, true);
  };
  const restore = (next: ActionSettings) => {
    if (next.returned?.ids.length) settle(next.returned.ids, false);
  };
  const turn = (enabled: boolean): void => {
    if (enabled) {
      change({ kind: "enable", enabled }, (next) => {
        if (next.on) offReport.current?.abort();
      });
      return;
    }
    const local = new Set(standing());
    change({ kind: "enable", enabled }, (next) => {
      settleLocal(next, local);
      const off = next.off;
      if (!off || (off.returned === 0 && off.since === null)) return;
      const { settledAt, since, screenedSince } = off;
      // Off names the stamp it was on since; without one there is nothing its Undo could restore.
      offReport.current?.abort();
      const offer = new AbortController();
      offReport.current = offer;
      report(
        words.off(off.returned, off.places),
        since === null
          ? undefined
          : () => {
              if (!offer.signal.aborted)
                change({ kind: "undo_off", settledAt, since, screenedSince }, restore);
            },
        offer.signal,
      );
    });
  };
  const exclude = (value: string, after?: () => void, exact?: true): void => {
    const local = new Set(standing());
    change({ kind: "exclude", value, ...(exact ? { exact } : {}) }, (next) => {
      after?.();
      const { settledAt } = next;
      if (!settledAt) return;
      settleLocal(next, local);
      report(words.excluded, () => change({ kind: "include", value, settledAt }, restore));
    });
  };
  const include = (value: string): void =>
    change({ kind: "include", value }, (next) => {
      if (!next.excluded.some((entry) => entry.value === value)) {
        report(words.removed, () => exclude(value, undefined, true));
      }
    });
  return { turn, exclude, include };
}
