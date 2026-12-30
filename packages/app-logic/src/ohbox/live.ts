import { useDisplayChoice } from "../consent/consent-row.js";
import type { CursorStaging } from "./staged-cursor.js";
import { useMirrorReplacing } from "../engine/context.js";
/**
 * THE OHBOX, LIVE: what the Ohbox's seat calls once (`packages/app/src/ohbox/Seat.tsx`). It assembles the list's
 * input (`OhboxListInput`) from the frame's side (`args`), the mail ground's readers and the engine, calls the
 * list's behaviour (`useOhboxList`) once, and binds the list's keys. THE MODEL OF A PLACE'S LIVE HOOK: another
 * place's `live.ts` has this shape and invents none.
 *
 * WHERE EACH INPUT COMES FROM. The frame (`args`): the open letter (the address's), the columns, the commands, the
 * scope every stored choice is kept under, the one press seam. The ground, each reader throwing where none stands:
 * the presented mirror, the partition, the consent row, the mail state. The engine: the row held in New, the tags.
 * The place's own state, kept here and gone with the place: the cursor row, the row's seed for Move, the time's
 * form. What only a file of `packages/app` can read (`own`): the words, the nodes of the document, the Screener's
 * doorbell, the composer's doors.
 *
 * EVERY PRESS LEAVES THROUGH `args.press`: a letter's verbs and the selection's are `useListVerbs` of
 * `../press/`, never spelled here.
 *
 * WHERE ONE COLUMN STANDS THE CURSOR ROW IS THE LIST'S OWN: a selection there moves the cursor and names no letter,
 * so `j` and `k` walk a list that stays drawn, show nothing and read nothing. The letter is named in the address,
 * and so drawn over the list, only once its row is entered (Enter, a press).
 */
import { organizingNoticeOf } from "./organizing-notice.js";
import { useOlderDestination } from "../lists/older-destination.js";
import { arrivalMs, awaitsReplyCopy, storeInstantOf } from "@ohmail/client-engine";
import type { EngineMessage, TagEntity as TagDTO } from "@ohmail/wire";
import { useMemo, useRef, useState, type RefObject } from "react";
import { useDemoMode, useEngine } from "../engine/context.js";
import {
  CURSOR_HINT_MS,
  cursorPlacementText,
  cursorPlacedHereText,
  useCursorPlacer,
  useKeyBindings,
} from "../keys/index.js";
import { useZoneNav } from "../keys/zone-nav.js";
import type { PlaceLiveArgs } from "../lists/place-live.js";
import type { NotOrganizingYet } from "../mail-state/mail-state.js";
import { useMailState } from "../mail-state/mail-state-binding.js";
import { readAfterVerb } from "../press/after-verb.js";
import type { ListVerbs } from "../press/list-verbs.js";
import { useStableCallback } from "../press/stable-callback.js";
import type { ListAnswer } from "../press/verb-context.js";
import { useDayClock } from "../session/day-clock.js";
import { senderName } from "../text/format.js";
import { useSentLabel } from "../text/row-copy.js";
import type { Translator } from "../text/translator.js";
import { useScreenerAcknowledgements } from "../consent/consent-row.js";
import { cursorRowKeys, type RowAsk } from "./cursor-verbs.js";
export type { RowAsk, RowAskKind } from "./cursor-verbs.js";
import { useOhboxMirror, useThreadFacts } from "./live-mirror.js";
import { useOpenAndCursor } from "./live-open.js";
import { useOhboxVerbs } from "./live-verbs.js";
import { useOhboxList } from "./ohbox-list.js";
import { useReplyDone } from "../writing/reply-done.js";
import type { ComposeLanding } from "../writing/send-landing.js";
import type { OhboxListInput, OhboxListModel, TagMenuPoint } from "./types.js";
import { keyboardRow } from "./walk.js";

export type { ListAnswer };

export function newComposeRow(rows: EngineMessage[], pending: ComposeLanding | null): EngineMessage[] {
  if (pending === null || pending === undefined) return rows;
  if (!pending.message.local) return rows;
  const earlier = rows.filter((m) => m.id !== pending.storedId);
  const pressedAt = arrivalMs(pending.message) ?? 0;
  const at = earlier.findIndex(
    (m) => Math.max(arrivalMs(m) ?? 0, Date.parse(m.openReadAt ?? "") || 0) <= pressedAt,
  );
  earlier.splice(at === -1 ? earlier.length : at, 0, pending.message);
  return earlier;
}

function useEarlierRows(rows: EngineMessage[], landing: ComposeLanding | null) {
  return useMemo(() => newComposeRow(rows, landing), [rows, landing]);
}

/** What only the Ohbox's seat can read: the words, the document's nodes, and what other features answer there. */
export interface OhboxLiveOwn {
  /** Clearing the filter restores the list position. The original letter is already in place. */
  readonly restoring?: boolean;
  /** The Ohbox's own words. */
  readonly t: Translator;
  /** The sentences its verbs say, by `namespace.key`: `ohbox`, `screening`, `session`, `tag` and `markAll`. */
  readonly words: Translator;
  /** The names the key sheet lists the keys under. */
  readonly shortcuts: Translator;
  /** The cursor's own sentence: that a first press placed it (`placed`, naming the key pressed). */
  readonly cursor: Translator;
  /** The zone the reader's clock runs in. */
  readonly zone: string;
  /** How a row is found under the list's scroller, and where a picker opens. */
  readonly rowSelector: string;
  readonly anchors: OhboxListInput["anchors"];
  /** The reading column's scroller, read when it is asked. */
  readonly readColRef: RefObject<HTMLDivElement | null>;
  /** Where the keyboard's zones stand: the reading column's target, and the list's open row. */
  readonly at: { readonly reading: string; readonly openRow: string };
  /** The Screener's doorbell, off the ground's one model: who waits, how many, and whether both answers are in. */
  readonly doorbell: {
    readonly initials: string[];
    readonly hues: number[];
    readonly count: number;
    readonly settled: boolean;
    readonly storeSettled: boolean;
  };
  /** The host's setup page, where it has one. */
  readonly setupHref: string | undefined;
  /** The one composer's doors for a letter. */
  readonly answer: (how: ListAnswer, m: EngineMessage) => void;
  /** More than one person besides the sender has the letter. */
  readonly replyAll: (m: EngineMessage) => boolean;
  /** The place's tag picker, pointed at a set of letters. */
  readonly pickTags: (ids: string[], anchor: HTMLElement | null, point?: TagMenuPoint) => void;
  /** A row was entered where one column stands: the keyboard goes to the letter over the list. */
  readonly onRowEntered: (id: string) => void;
  /** Stands a cursor row's question (Move's places, Delete's ask) or takes it away: the seat draws it. */
  readonly askRow: (ask: RowAsk | null) => void;
  /** How a selection waits for its row to be painted first (`staged-cursor.ts`); none where nothing is painted. */
  readonly cursorStaging?: CursorStaging | null;
}

/** What the seat stands above the Ohbox's columns: the model, and the facts the words beside the list are said from. */
export interface OhboxLive {
  readonly model: OhboxListModel;
  readonly replacing: boolean;
  readonly now: Date;
  readonly absoluteTime: boolean;
  readonly flipTime: () => void;
  readonly tags: TagDTO[];
  readonly toggleTag: ListVerbs["toggleTag"];
  readonly bulkToggleTag: ListVerbs["bulkToggleTag"];
  readonly mail: {
    mailboxes: number | null;
    screenerCandidate: boolean;
    arrived: number;
    quietPull?: boolean;
  };
  readonly notOrganizing: NotOrganizingYet | null;
  readonly sentLabelOf: (m: EngineMessage) => { label: string } | null;
  /** The Ohbox is on screen as its own answer: rows in it, or the mail state settled (an empty Ohbox that is so). */
  readonly onScreen: boolean;
}

/**
 * THE KEYS, one layer: the list's own, then the cursor row's verbs where one column stands and no letter is over the
 * list (`cursor-verbs.ts`). And the keyboard's two zones, the list and the reading column.
 */
function useOhboxKeys(
  args: PlaceLiveArgs,
  own: OhboxLiveOwn,
  model: OhboxListModel,
  act: ListVerbs["onMessageAction"],
  replacing: boolean,
  tagsEnabled: boolean,
): void {
  const engine = useEngine();
  const cursorRow = args.plan.columns === 1 && args.route.open === null;
  const selected = model.selected;
  const members =
    cursorRow && selected
      ? model.navRows.find((row) => row.members.some(({ id }) => id === selected.id))?.members
      : undefined;
  useKeyBindings(
    replacing
      ? []
      : [
          /* The open letter's tags are chosen at its own bar (the reader's key); here for a set, or a row alone. */
          ...model.keys.filter(
            (binding) =>
              binding.chord !== "t" ||
              (tagsEnabled && (cursorRow || selected === null || model.picked.size > 0)),
          ),
          ...(cursorRow
            ? cursorRowKeys({
                t: own.shortcuts,
                row: selected,
                pendingReplyCopy: members
                  ? members.some(({ id }) => awaitsReplyCopy(engine.store, id))
                  : awaitsReplyCopy(engine.store, selected?.id),
                replyAll: selected !== null && own.replyAll(selected),
                deletable:
                  selected !== null && engine.verbRead().get<EngineMessage>("message", selected.id) != null,
                act,
                ask: (kind, m) => own.askRow({ kind, letter: m, act: (action) => act(action, m) }),
              })
            : []),
        ],
  );
  useZoneNav(own.shortcuts, {
    list: model.zone.list,
    reader: {
      selector: own.at.reading,
      focusSelector: `${own.at.reading}, [data-read-stop]`,
      ...model.zone.reader,
    },
    listFocusSelector: own.at.openRow,
  });
}

/**
 * THE PLACER: a letter's verb pressed while the list holds no cursor places the cursor, says so in the frame's
 * report, and does nothing else (`../keys/keymap.ts`, `CursorPlacer`): the second press acts. Where it places: the
 * row that has the keyboard (itself or one of its small buttons), else the letter last read or selected in this
 * list while it still stands in it, else the first row — the other lists' order (`../place-list/walk.ts`). The
 * placed row is a selection as a person's own: beside the list its letter is shown, a preview that reads nothing;
 * on one column the cursor row alone moves. It declines where there is nothing to place on or a press would take a
 * letter away: a cursor that stands, a letter the address names, a list with no row, a row the list has not mounted.
 */
function useOhboxPlacer(
  args: PlaceLiveArgs,
  own: OhboxLiveOwn,
  model: OhboxListModel,
  replacing: boolean,
): void {
  /* The letter last read or selected here, kept for as long as the place stands, like the other lists' kept row:
     after a letter is read and closed the verb's first press comes back to it, not to the list's top. */
  const lastRead = useRef<string | null>(null);
  if (model.selected !== null) lastRead.current = model.selected.id;
  useCursorPlacer((label) => {
    if (replacing) return false;
    const first = model.firstRow;
    if (model.selected !== null || args.route.open !== null) return false;
    if (first === null) return false;
    const order = model.navRows.map((row) => row.openTarget.id);
    const held = keyboardRow(model.listScrollerRef.current);
    const read = lastRead.current;
    const chosen =
      (held !== null && order.includes(held) ? held : null) ??
      (read !== null && order.includes(read) ? read : null) ??
      first;
    const row = own.anchors.row(chosen);
    if (row === null) return false;
    model.selectByUser(chosen);
    /* The nudge a pressed row's selection gets: the placed row is on screen when the sentence names it. */
    row.scrollIntoView?.({ block: "nearest" });
    if (chosen === first) {
      args.report(cursorPlacementText(own.cursor, label), { duration: CURSOR_HINT_MS });
    } else {
      args.report(cursorPlacedHereText(own.cursor, label), { duration: CURSOR_HINT_MS });
    }
    return true;
  }, "view");
}

/** Keep the engine's read hold aligned with the reader and Undo. */
function useOhboxReadHold(engine: ReturnType<typeof useEngine>) {
  return {
    onHoldRow: useStableCallback((id: string | null) => {
      if (id === null) engine.releaseOpenRow();
      else engine.holdOpenRow(id);
    }),
    onRestoreHold: useStableCallback((id: string) => engine.restoreOpenRow(id)),
  };
}

/** The list's callbacks into the frame and the scoped display preferences. */
function useOhboxListCallbacks({ commands, plan, scope }: PlaceLiveArgs, own: OhboxLiveOwn) {
  const [after] = useDisplayChoice("afterVerb", readAfterVerb(scope));
  return {
    onDoorbell: useStableCallback(() => commands.go({ place: "screener" })),
    onAddTag: useStableCallback((id: string, anchor: HTMLElement | null, point?: TagMenuPoint) =>
      own.pickTags([id], anchor, point),
    ),
    columnHidden: useStableCallback(() => plan.columns === 1),
    afterVerb: useStableCallback(() => after),
  };
}

function oldestMessage(messages: readonly EngineMessage[]): EngineMessage | undefined {
  let oldest: EngineMessage | undefined;
  for (const message of messages) {
    if (!oldest || storeInstantOf(message) < storeInstantOf(oldest)) oldest = message;
  }
  return oldest;
}

export function useOhboxLive(
  args: PlaceLiveArgs,
  own: OhboxLiveOwn,
  initialSquare: string | null = null,
  pendingCompose: ComposeLanding | null = null,
  tagsEnabled = true,
): OhboxLive {
  const engine = useEngine();
  const demo = useDemoMode();
  const { state: mail, mailboxes: facts } = useMailState();
  const { press, scope } = args;
  const now = useDayClock(null, own.zone);
  const mirror = useOhboxMirror();
  const threads = useThreadFacts();
  const where = useOpenAndCursor(args, {
    onRowEntered: own.onRowEntered,
    row: own.anchors.row,
    restoring: own.restoring,
  });
  const previouslySeen = useEarlierRows(mirror.ohbox.previouslySeen, pendingCompose);
  const [absoluteTime, setAbsoluteTime] = useState(false);
  const flipTime = useStableCallback(() => setAbsoluteTime((v) => !v));
  const sentLabelOf = useSentLabel(own.t);
  const notOrganizing = demo ? null : organizingNoticeOf(facts);
  const { verbs, markSeen, readSetFor, markAllRead } = useOhboxVerbs({
    args,
    mirror,
    words: own.words,
    zone: own.zone,
    answer: own.answer,
    pickTags: own.pickTags,
    ownFaceFor: where.ownFaceFor,
    forwardTargetFor: where.forwardTargetFor,
  });

  const acknowledgements = useScreenerAcknowledgements();
  const oldest = useMemo(() => oldestMessage(mirror.surface), [mirror.surface]);
  const model = useOhboxList({
    hasOlderHistory: useOlderDestination("history", oldest, press.deleting.held),
    demo,
    pickScope: demo ? null : scope,
    replyStore: engine.store,
    trashConfirmation: {
      acknowledged: acknowledgements.has("moveToTrash"),
      remember: () => acknowledgements.remember?.("moveToTrash"),
    },
    /* The reply that last settled, as the one composer holds it: its letter is marked read and slides to Earlier. */
    replyDone: useReplyDone(),
    ...(own.setupHref === undefined ? {} : { setupHref: own.setupHref }),
    resurfacedRows: mirror.resurfacedRows,
    newForYou: mirror.ohbox.newForYou,
    previouslySeen,
    ...threads,
    absoluteTime,
    initialSquare,
    onToggleTime: flipTime,
    tags: mirror.tags,
    now,
    selectedId: where.selectedId === pendingCompose?.id ? pendingCompose.message.id : where.selectedId,
    cursorStaging: own.cursorStaging ?? null,
    lastActed: verbs.lastActed,
    onSelect: where.onSelect,
    onLandAfterVerb: where.onLandAfterVerb,
    onEnterReader: where.onEnterReader,
    /* A hit opened INTO the Ohbox as entered (the frame's one-shot): its row is entered once it is shown. */
    enterId: args.entered.letter,
    onEntered: args.entered.taken,
    onMarkSeen: markSeen,
    ...useOhboxReadHold(engine),
    readerId: where.readerId,
    readSetFor,
    undoLink: press.undoLink,
    doorbellInitials: own.doorbell.initials,
    doorbellHues: own.doorbell.hues,
    doorbellCount: own.doorbell.count,
    doorbellSettled: own.doorbell.settled,
    notOrganizingYet: notOrganizing,
    /* May the list state its emptiness as a fact yet? The mail state's answer, and the Screener's store's. */
    settled: mail.settled && own.doorbell.storeSettled,
    owed: mail.owed,
    ...useOhboxListCallbacks(args, own),
    onAction: verbs.onMessageAction,
    onDropTag: tagsEnabled ? verbs.dropTag : undefined,
    bulk: verbs.bulkVerbs,
    onMarkAllRead: markAllRead,
    t: own.t,
    rowSelector: own.rowSelector,
    anchors: own.anchors,
    readColRef: own.readColRef,
    senderName,
    sentLabelOf,
  });
  const replacing = useMirrorReplacing();
  useOhboxKeys(args, own, model, verbs.onMessageAction, replacing, tagsEnabled);
  useOhboxPlacer(args, own, model, replacing);

  return {
    model,
    replacing,
    now,
    absoluteTime,
    flipTime,
    tags: mirror.tags,
    toggleTag: verbs.toggleTag,
    bulkToggleTag: verbs.bulkToggleTag,
    mail: {
      mailboxes: facts === null ? null : facts.length,
      screenerCandidate: mail.screenerCandidate,
      arrived: mail.count,
      quietPull: mail.quietPull,
    },
    notOrganizing,
    sentLabelOf,
    /* Today's rule for the switch mark's end at the Ohbox, word for word. */
    onScreen: mail.settled || model.shown.length > 0,
  };
}
