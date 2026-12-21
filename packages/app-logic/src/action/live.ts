/**
 * ACTION, LIVE: what its seat calls once (`packages/app/src/action/Seat.tsx`), and what its rail count reads for the
 * frame's life (`useActionUnread`). The letters are the engine's (`actionView`, `engine.ts`), read off the presented
 * mirror; the list beside the reader is the list places' own (`../place-list`), so a letter opens, reads and walks as
 * it does in a folder. Its own verbs: Done, Not action (`presses.ts`), and To Ohbox, the shipped Move › Ohbox.
 *
 * Keys, on the open letter, else on the row the keys are on: `n` Not action, `o` To Ohbox, `⇧I` Done.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { atStamp, useDerivedVersion, useEngine, useEngineOrNull } from "../engine/context.js";
import { useKeyBindings } from "../keys/index.js";
import type { PlaceLiveArgs } from "../lists/place-live.js";
import { useMailState } from "../mail-state/mail-state-binding.js";
import { usePlaceListFeed, usePlaceListKeys, type PlaceListLiveOwn } from "../place-list/live.js";
import { listMessageKey } from "../place-list/walk.js";
import { useStableCallback } from "../press/stable-callback.js";
import { usePresented, usePresentedMirror } from "../reading/presented-mirror.js";
import type { ActionVisit, ListVisit } from "../reading/list-meeting.js";
import { useDayClock } from "../session/day-clock.js";
import { stampOver } from "../text/format.js";
import { actionOriginOf, actionView, type ActionView } from "./engine.js";
import { countOf, isEmpty, type ActionModel } from "./model.js";
import { usePlaceList } from "../place-list/place-list.js";
import { listSurface } from "@ohmail/client-engine";
import { actionPresses, type ActionPresses, type ActionPressWords } from "./presses.js";
import type { ActionWire } from "./wire.js";

/** What only Action's seat can read. */
import { useQuickLetters } from "../lists/quick-find.js";

export interface ActionLiveOwn extends PlaceListLiveOwn {
  readonly zone: string;
  /** The host's wire for Action's presses; null where it carries none (the demo). */
  readonly wire: ActionWire | null;
  readonly actionWords: ActionPressWords & {
    readonly keyDone: string;
    readonly keyNotAction: string;
    readonly keyToOhbox: string;
    /** The letter's bar: Done, To Ohbox, Not action. */
    readonly verbs: ActionVisit["words"];
  };
  readonly sender: (m: EngineMessage) => string;
  /** The place a letter came from, as a word. */
  readonly origin: (m: EngineMessage) => string;
}

/** Outside a field a key is the place's. */
const outsideText = (e: KeyboardEvent): boolean => {
  const t = e.target;
  return !(
    t instanceof HTMLElement &&
    (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")
  );
};

export function useActionLive(args: PlaceLiveArgs, own: ActionLiveOwn): ActionModel {
  const presented = usePresented(); // throws where no ground stands above
  const derived = useDerivedVersion();
  const now = useDayClock(null, own.zone);
  const openId = args.route.open;
  /* The open letter keeps the group it stood in while it stays open: read in place, it files under Earlier once it is
     left, and the row under the cursor never moves while it is read. */
  const keptNew = useRef<string | null>(null);
  const base = useMemo(() => atStamp(derived, actionView(presented)), [presented, derived]);
  if (openId === null) keptNew.current = null;
  else if (keptNew.current !== openId)
    keptNew.current = base.fresh.some((m) => m.id === openId) ? openId : null;
  const kept = keptNew.current;
  const standing = useMemo(
    () => (kept === null ? base : atStamp(derived, actionView(presented, { openHeld: kept }))),
    [base, kept, presented, derived],
  );
  const view = useVisibleAction(standing);
  const all = useMemo(() => [...view.fresh, ...view.earlier], [view]);
  const rows = useQuickLetters("action", all);
  const fresh = useQuickLetters("action", view.fresh, false);
  const earlier = useQuickLetters("action", view.earlier, false);
  const feed = usePlaceListFeed(args, own, rows);
  /* Action opens no letter on arrival: its list stands alone until a row is chosen. */
  const list = usePlaceList({ ...feed.list, arrival: "rest", rows });
  const surface = listSurface({ settled: feed.settled, count: rows.length, pending: feed.owed });
  const { wire, actionWords: words, sender, origin } = own;
  const settle = useActionSettle();
  const { undoToast: report, reserveUndo } = args.press;
  const presses = useMemo(
    () =>
      wire === null
        ? null
        : actionPresses({ settle, change: wire.change, report, reserveUndo, words, sender, origin }),
    [wire, settle, report, reserveUndo, words, sender, origin],
  );
  /* The letter that leaves: where two columns stand, the next one opens in its place; on one, the list comes back. */
  const leave = useStableCallback((m: EngineMessage) => {
    if (args.route.open !== m.id) return;
    const at = rows.findIndex((r) => r.id === m.id);
    const next = rows[at + 1] ?? rows[at - 1] ?? null;
    args.commands.open(args.plan.columns === 2 && next !== null ? next.id : null);
  });
  const { doneOffered, done } = useDone(standing.fresh, presses, leave);
  const notAction = useStableCallback((m: EngineMessage) => {
    if (presses === null) return;
    leave(m);
    presses.notAction(m);
  });
  const toOhbox = useStableCallback((m: EngineMessage) => {
    leave(m);
    feed.list.act("move:ohbox", m);
  });
  const returnToOrigin = useStableCallback((m: EngineMessage) => {
    if (presses === null) return;
    leave(m);
    presses.moveToOrigin(m);
  });
  const offerDone = !!list.visit?.row && doneOffered(list.visit.row);
  const visit = useMemo<ListVisit | null>(() => {
    const v = list.visit;
    if (v === null || !v.row?.needsAction) return v;
    const m = v.row;
    const action: ActionVisit = {
      line: { reason: m.needsAction!.reason, deadline: m.needsAction!.deadline },
      done: offerDone ? () => done(m) : null,
      toOhbox: () => toOhbox(m),
      ...(presses !== null && actionOriginOf(m) !== null ? { returnToOrigin: () => returnToOrigin(m) } : {}),
      notAction: () => notAction(m),
      words: words.verbs,
    };
    return { ...v, action };
  }, [list.visit, presses, offerDone, done, toOhbox, returnToOrigin, notAction, words.verbs]);
  /* The keys act on the open letter, else on the row the keys are on. */
  const target = (): EngineMessage | undefined => {
    const id = args.route.open ?? list.cursor;
    return id === null ? undefined : rows.find((m) => m.id === id);
  };
  useActionKeys(target, words, { answers: presses !== null, doneOffered, done, notAction, toOhbox });
  const placeList = useMemo(() => ({ ...list, visit }), [list, visit]);
  usePlaceListKeys(placeList, own);
  const stamp = useMemo(() => stampOver(now), [now]);
  const count = countOf({ settled: feed.settled, owed: feed.owed, count: rows.length }, view.unread);
  return {
    list: placeList,
    fresh,
    earlier,
    unread: count,
    loading: surface === "skeleton" || surface === "pending",
    empty: isEmpty(surface),
    stamp,
    origin,
    doneOffered,
    done,
    notAction,
    toOhbox,
    answers: presses !== null,
  };
}

interface Completion {
  read: boolean;
  settledAt?: string;
}

function completionStore() {
  const held = new Map<string, Completion>();
  const listeners = new Set<() => void>();
  let revision = 0;
  return {
    held,
    snapshot: () => revision,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh() {
      revision++;
      for (const notify of listeners) notify();
    },
  };
}

// A save can outlive the Action screen. Only visits using the same engine share it.
const completions = new WeakMap<ReturnType<typeof useEngine>, ReturnType<typeof completionStore>>();

function useCompletions() {
  const engine = useEngine();
  let store = completions.get(engine);
  if (!store) {
    store = completionStore();
    completions.set(engine, store);
  }
  return store;
}

// A completion hides the row until the mirror files it under Earlier or the write is refused.
function useVisibleAction(view: ActionView) {
  const { held, subscribe, snapshot, refresh } = useCompletions();
  const revision = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (!held.size) return;
    const rows = new Map(view.fresh.map((m) => [m.id, m]));
    for (const [id, press] of held) {
      const row = rows.get(id);
      if (row && !row.unread) press.read = true;
      if (!press.settledAt) continue;
      // A sync can skip the intermediate read and deliver only the newer unread letter.
      if (!row || (row.unread && (press.read || Date.parse(row.updatedAt) > Date.parse(press.settledAt)))) {
        held.delete(id);
        refresh();
      }
    }
  }, [view, revision, held, refresh]);
  return useMemo(() => {
    if (!atStamp(revision, held).size) return view;
    const visible = (m: EngineMessage) => !held.has(m.id);
    const fresh = view.fresh.filter(visible);
    const earlier = view.earlier.filter(visible);
    return { fresh, earlier, unread: fresh.filter((m) => m.unread).length };
  }, [view, held, revision]);
}

function useDone(
  fresh: readonly EngineMessage[],
  presses: ActionPresses | null,
  leave: (m: EngineMessage) => void,
) {
  const { held, refresh } = useCompletions();
  const rows = useMemo(() => new Map(fresh.map((m) => [m.id, m])), [fresh]);
  const doneOffered = useStableCallback(
    (m: EngineMessage) => presses !== null && rows.has(m.id) && !held.has(m.id),
  );
  const done = useStableCallback((m: EngineMessage) => {
    if (!presses || !doneOffered(m)) return;
    const press: Completion = { read: !m.unread };
    held.set(m.id, press);
    leave(m);
    refresh();
    presses.done(m, (settledAt) => {
      if (held.get(m.id) !== press) return;
      if (settledAt === null) held.delete(m.id);
      else press.settledAt = settledAt;
      refresh();
    });
  });
  return { doneOffered, done };
}

/** The place's own keys, on the open letter, else on the row the keys are on: `n`, `o` and `⇧I`. */
function useActionKeys(
  target: () => EngineMessage | undefined,
  words: ActionLiveOwn["actionWords"],
  verbs: {
    readonly answers: boolean;
    readonly doneOffered: (m: EngineMessage) => boolean;
    readonly done: (m: EngineMessage) => void;
    readonly notAction: (m: EngineMessage) => void;
    readonly toOhbox: (m: EngineMessage) => void;
  },
): void {
  const { answers, doneOffered, done, notAction, toOhbox } = verbs;
  const aimed = target();
  const verb = (chord: string, label: string, press: (m: EngineMessage) => void, disabled = false) =>
    listMessageKey(aimed !== undefined, {
      chord,
      label,
      when: outsideText,
      disabled,
      run: () => {
        const m = target();
        if (m) press(m);
      },
    });
  useKeyBindings([
    verb("n", words.keyNotAction, notAction, !answers),
    verb("o", words.keyToOhbox, toOhbox),
    verb("shift+i", words.keyDone, done, !answers || (aimed !== undefined && !doneOffered(aimed))),
  ]);
}

/**
 * How many unread letters stand in Action, off the mail ground alone (the sidebar, the dock, the circle): drawn for
 * the frame's life while the place's own model stands only with its columns. Null while it may not be stated.
 */
export function useActionUnread(): number | null {
  const presented = usePresented(); // throws where no ground stands above
  const derived = useDerivedVersion();
  const { state } = useMailState();
  const counted = useVisibleAction(
    useMemo(() => atStamp(derived, actionView(presented)), [presented, derived]),
  );
  return (
    countOf(
      { settled: state.settled, owed: state.owed, count: counted.fresh.length + counted.earlier.length },
      counted.unread,
    ) ?? null
  );
}

/** The letters standing in Action now. */
export function useActionIds(): ReadonlySet<string> {
  const presented = usePresented();
  const derived = useDerivedVersion();
  return useMemo(() => atStamp(derived, actionView(presented)).ids, [presented, derived]);
}

/** Whether any letter stands in Action: the switch is on where the device has not heard it yet. */
export function useActionHolds(): boolean {
  return useActionIds().size > 0;
}

/** Takes lifts off on this device at once (`true`), or puts them back (`false`). */
function useActionSettle(): (ids: readonly string[], settled: boolean) => void {
  const engine = useEngine();
  return useStableCallback((ids: readonly string[], settled: boolean) => {
    for (const id of ids) engine.settleNeedsAction(id, settled);
  });
}

/** What Settings' presses send back at once on this device: Off, an exclusion by hand, and their Undos. */
export interface ActionReturns {
  /** The letters in Action at the press. */
  readonly standing: () => readonly string[];
  readonly settle: (ids: readonly string[], settled: boolean) => void;
}

/** {@link ActionReturns} where a mail ground stands; nothing to send back where none does (a sheet drawn alone). */
export function useActionReturns(): ActionReturns {
  const presented = usePresentedMirror();
  const engine = useEngineOrNull();
  const standing = useStableCallback(() => (presented === null ? [] : [...actionView(presented).ids]));
  const settle = useStableCallback((ids: readonly string[], settled: boolean) => {
    for (const id of ids) engine?.settleNeedsAction(id, settled);
  });
  return useMemo(() => ({ standing, settle }), [standing, settle]);
}
