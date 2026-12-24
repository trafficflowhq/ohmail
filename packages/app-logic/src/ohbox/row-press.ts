/** What a press and a drag on a row stand for: the open, the select, the pick, and the drop's verbs. */
import type { EngineMessage } from "@ohmail/wire";
import type { OhboxRow as OhboxRowGroup } from "@ohmail/client-engine";
import type { DragSource, RailDropTarget } from "../lists/drag-source.js";
import type { OhboxGroups } from "./groups.js";
import type { PickSet, PickVerbs } from "./picks.js";
import type { StagedCursor } from "./staged-cursor.js";
import type { OhboxListInput, OhboxListModel } from "./types.js";

/** What a drag reads: the rows, the picks, and the verbs a drop runs. */
export function ohboxDrag(
  input: OhboxListInput,
  byId: Map<string, EngineMessage>,
  { model: { navRows }, rowIndexOf }: OhboxGroups,
  { picked, clearPicked }: PickSet,
  { pickedIds, pickedRowCount, runBulk }: PickVerbs,
  groupSenders: (g: OhboxRowGroup) => string,
): OhboxListModel["drag"] {
  const { senderName, sentLabelOf, threadSubject, onDropTag, onAction, bulk } = input;
  /**
   * DRAG-TO-FILE — what a row's drag STANDS FOR, and what a drop DISPATCHES: The gesture lives in
   * `shell/drag-file.ts`; these two closures are the semantics, and they are deliberately thin because every arm is
   * an EXISTING verb:
   * · a picked row drags the whole selection and a drop is `runBulk` — the bulk bar's own commit, selection-clear
   *   included;
   * · a lone row is the pill's `onAction`, verbatim;
   * · a folded conversation outside the selection is the bulk fan-out over its members — the row says "⤷ 5", so the
   *   drop acts on five, exactly as a pick of that row would;
   */

  /**
   * · a tag drop is the picker's apply (`onDropTag` → `bulkToggleTag`, apply-direction).
   * Fresh closures each render, read through the hook's ref at use time — nothing here can run stale, and nothing is
   * memoised for a gesture that happens at hand speed.
   */
  /* THE DRAG'S LOOKUP IS the three groups', the list every verb resolves against. */
  const dragRowOf = (id: string): EngineMessage | undefined => byId.get(id);
  const dragSourceFor = (rowId: string): DragSource | null => {
    const idx = rowIndexOf(rowId);
    const g = idx < 0 ? null : navRows[idx]!;
    if (g === null) return null;
    const members = g.members;
    const selection = picked.size > 0 && members.every((m) => picked.has(m.id));
    const ids = selection ? pickedIds : members.map((m) => m.id);
    const messages = ids.map(dragRowOf).filter((m): m is EngineMessage => m != null);
    if (messages.length === 0) return null;
    // The ghost wears what the ROW shows — same sender line, same subject — so what is in
    // hand is recognisably the thing that was picked up.
    const shown = members.length > 1 ? g.face : members[0]!;
    const sent = sentLabelOf(shown);
    const from = members.length > 1 ? groupSenders(g) : sent ? sent.label : senderName(shown);
    const subject = members.length > 1 ? (threadSubject?.(g.key) ?? shown.subject) : shown.subject;
    const rows = selection ? pickedRowCount : 1;
    return { ids: messages.map((m) => m.id), rows, messages, label: { from, subject }, selection };
  };

  const onRailDrop = (target: RailDropTarget, source: DragSource): void => {
    /* A folder drop is the folder's own move (the seat's): it reaches no pile verb. */
    if (target.kind === "folder") return;
    if (target.kind === "tag") {
      onDropTag?.(source.ids, target.tagId);
      if (source.selection) clearPicked();
      return;
    }
    if (source.selection) {
      runBulk(target.action);
      return;
    }
    if (source.ids.length === 1) {
      const m = dragRowOf(source.ids[0]!);
      if (m) onAction(target.action, m);
      return;
    }
    bulk.run(target.action, source.ids, { conversationIds: new Set(source.ids), rows: source.rows });
  };

  return { sourceFor: dragSourceFor, onDrop: onRailDrop };
}

/** What a press reads: the column, the picks, the cursor, and the open. */
export interface PressParts {
  input: OhboxListInput;
  picked: ReadonlySet<string>;
  togglePick: (id: string) => void;
  selected: EngineMessage | null;
  open: (m: EngineMessage, wholeThread?: true) => void;
  selectByUser: (id: string, extend?: boolean, wholeThread?: true) => void;
  enter: (m: EngineMessage) => void;
  /** The cursor shown ahead of the selection, where the host stages one. */
  staged?: StagedCursor;
}

export function ohboxPressRow({
  input,
  picked,
  togglePick,
  selected,
  open,
  selectByUser,
  enter,
  staged,
}: PressParts): OhboxListModel["pressRow"] {
  /** A press on a row, singleton or folded: the open target answers, row MEMBERSHIP says whether it is the open one. */
  const pressRow: OhboxListModel["pressRow"] = (g, keyboard) => {
    const target = g.openTarget;
    const wholeThread = g.members.length > 1 ? true : undefined;
    if (!keyboard && input.columnHidden() && picked.size > 0) {
      // The same contract as the singleton row above — and a folded row toggles all of
      // its members, which is what `togglePick` does with a row id.
      togglePick(target.id);
    } else if (
      input.columnHidden() ||
      (staged?.read() == null && selected != null && g.members.some((m) => m.id === selected.id))
    ) {
      open(target, wholeThread);
    } else {
      /* A press on another row: the row is the cursor's at once, and its letter follows once that is painted. */
      const select = () => {
        selectByUser(target.id, false, wholeThread);
        enter(target);
      };
      if (staged && !keyboard) staged.stage(target.id, select);
      else select();
    }
  };
  return pressRow;
}
