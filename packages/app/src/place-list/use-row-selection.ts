import { useMemo } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { selectionKeys, useListSelection, type RowMembers } from "@ohmail/app-logic/lists/selection";
import type { ListVerbs } from "@ohmail/app-logic/place-list";
import { deleteKeyBindings } from "@ohmail/app-logic/press/delete-undo";
import { useOptionalKeyBindings } from "@ohmail/app-logic/keys";
import type { RowProps } from "@ohmail/ui/mail";
import type { PaneProps } from "../frame/contract.js";
import { useText } from "../text/index.js";

export interface RowSelectionInput {
  /** Which list this is, where the same mount shows several: another one starts with nothing picked. */
  readonly scope?: string;
  /** The row the list stands on: its open letter, or the keyboard's cursor. */
  readonly cursor?: string | null;
  /** Puts the cursor on a row without entering its letter. */
  readonly moveTo?: (id: string) => void;
  /** The keys that pick are this list's now: no letter stands over it. */
  readonly keys?: boolean;
  /** What a row's circle and `x` pick, where the rows are not letters. */
  readonly label?: string;
  /** The members the list holds past the rows it draws: a pick of one is kept, counted and acted on. */
  readonly keeps?: (id: string) => boolean;
}

type Pane = Pick<PaneProps, "plan" | "route">;

/** Beside the reading column a list keeps its keys; where the open letter stands over it, the keys are the letter's. */
export const listHasKeys = ({ plan, route }: Pane): boolean => plan.columns === 2 || route.open === null;

/** The rows of a list, one letter or one sender each, and what is picked among them. */
export function useRowSelection<Row extends Member, Member extends { readonly id: string } = Row>(
  order: readonly Row[],
  { scope, cursor = null, moveTo, keys = true, label: rowLabel, keeps }: RowSelectionInput = {},
  several?: RowMembers<Row, Member>,
) {
  const t = useText("ohbox");
  const label = rowLabel ?? t("keyPick");
  const rows = useMemo(
    () => order.map((row) => ({ members: several?.of(row) ?? [row], openTarget: row })),
    [order, several],
  );
  const membersAt = useMemo(
    () => (several ? new Map(rows.map((row) => [row.openTarget.id, row.members])) : null),
    [rows, several],
  );
  const selection = useListSelection<Member>(rows, {
    scope,
    cursorOf: () => cursor,
    successor: several?.successor,
    keeps,
  });
  const { picked, pickedIds, pickedRowCount, holds, clearPicked, togglePick, extendPickTo } = selection;
  const active = pickedRowCount > 0;
  const bindings = selectionKeys({
    ...selection,
    t,
    pickLabel: label,
    empty: order.length === 0,
    cursor: cursor !== null && holds(cursor) ? cursor : null,
    active,
    extendPick: (dir) => selection.extendPick(dir, moveTo),
  });
  useOptionalKeyBindings(keys ? [bindings.clear, bindings.pick, ...bindings.range] : []);
  return {
    active,
    count: pickedRowCount,
    ids: pickedIds,
    clear: clearPicked,
    rowProps: (id: string): Pick<RowProps, "selection" | "picked"> =>
      holds(id)
        ? {
            picked: picked.has(id) || (membersAt?.get(id)?.some((member) => picked.has(member.id)) ?? false),
            selection: { label, active, onPress: (extend) => (extend ? extendPickTo : togglePick)(id) },
          }
        : {},
  };
}

export type RowSelection = ReturnType<typeof useRowSelection>;

/** A list of letters as its place has it: the rows a pick can hold, the verbs over them, the cursor and its walk. */
interface MailList {
  readonly rows: readonly EngineMessage[];
  readonly keeps?: (id: string) => boolean;
  readonly verbs?: ListVerbs;
  readonly cursor: string | null;
  readonly walk: { readonly select: (id: string) => void };
}

/** A selection takes precedence over the open letter. A refused move keeps the picks. */
export function useMailRowSelection(
  { rows, keeps, verbs, cursor, walk }: MailList,
  pane: Pane,
  scope?: string,
) {
  const selection = useRowSelection(rows, {
    scope,
    cursor,
    moveTo: walk.select,
    keeps,
    keys: verbs !== undefined && listHasKeys(pane),
  });
  const ohbox = useText("ohbox");
  /* With every picked row out of sight the keys still mean the picks, never the open letter. */
  const first = selection.active ? (rows.find(({ id }) => id === selection.ids[0]) ?? rows[0]) : undefined;
  const run = (action: "delete" | "resurface") => () => {
    if (verbs?.bulkVerbs.run(action, selection.ids)) selection.clear();
  };
  useOptionalKeyBindings(
    first && verbs
      ? [
          /* The quick press books tomorrow without asking; the bar's verb asks when. */
          {
            chord: "b",
            group: "message",
            place: "lists",
            label: ohbox("keySelResurface"),
            run: run("resurface"),
          },
          ...deleteKeyBindings({
            focused: first,
            label: ohbox("keySelDelete"),
            canDelete: true,
            run: run("delete"),
          }),
        ]
      : [],
  );
  return selection;
}
