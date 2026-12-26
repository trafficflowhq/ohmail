import { useLayoutEffect, useMemo, useRef } from "react";
import type { EngineMessage } from "@ohmail/wire";
import type { ListVerbs } from "@ohmail/app-logic/place-list";
import { deleteKeyBindings } from "@ohmail/app-logic/press/delete-undo";
import { useOptionalKeyBindings } from "@ohmail/app-logic/keys";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { usePickSet } from "@ohmail/app-logic/ohbox";
import type { RowProps } from "@ohmail/ui/mail";
import { useText } from "../text/index.js";

/** `cursor`: the row the list stands on (its open letter or keyboard cursor), where a Shift-click's range starts. */
export function useRowSelection<Row extends { readonly id: string }>(
  order: readonly Row[],
  scope?: string,
  cursor: string | null = null,
) {
  const t = useText("ohbox");
  const label = t("keyPick");
  const { rows, indices } = useMemo(
    () => ({
      rows: order.map((row) => ({ members: [row] })),
      indices: new Map(order.map((row, index) => [row.id, index])),
    }),
    [order],
  );
  const indexOf = (id: string | null) => (id === null ? -1 : (indices.get(id) ?? -1));
  const standing = useRef(cursor);
  standing.current = cursor;
  const { picked, setPicked, anchor, clearPicked, togglePick, extendPickTo } = usePickSet(
    rows,
    indexOf,
    () => standing.current,
  );
  const reset = useStableCallback(clearPicked);
  useLayoutEffect(reset, [scope, reset]);
  // A row hidden by a filter must not rejoin a later bulk action when the filter clears.
  useLayoutEffect(() => {
    if (anchor.current !== null && !indices.has(anchor.current)) anchor.current = null;
    if (picked.size && [...picked].some((id) => !indices.has(id))) {
      setPicked((current) => new Set([...current].filter((id) => indices.has(id))));
    }
  }, [anchor, indices, picked, setPicked]);
  // A letter shown in several tag groups appears in the order more than once; count and list it once, its first row.
  const { pickedRows, pickedIds } = useMemo(() => {
    const seen = new Set<string>();
    const pickedRows: Row[] = [];
    for (const row of order) {
      if (!picked.has(row.id) || seen.has(row.id)) continue;
      seen.add(row.id);
      pickedRows.push(row);
    }
    return { pickedRows, pickedIds: seen };
  }, [order, picked]);
  const active = pickedRows.length > 0;
  useOptionalKeyBindings(
    active
      ? [
          {
            chord: "Escape",
            group: "message",
            label: t("keyClear"),
            inInput: true,
            run: clearPicked,
          },
        ]
      : [],
  );
  return {
    active,
    pickedRows,
    ids: [...pickedIds],
    clear: clearPicked,
    rowProps: (id: string): Pick<RowProps, "selection" | "picked"> => {
      return !indices.has(id)
        ? {}
        : {
            picked: picked.has(id),
            selection: { label, active, onPress: (extend) => (extend ? extendPickTo : togglePick)(id) },
          };
    },
  };
}

export type RowSelection = ReturnType<typeof useRowSelection>;

/** A selection takes precedence over the open letter. A refused move keeps the picks. */
export function useMailRowSelection(
  rows: readonly EngineMessage[],
  verbs: ListVerbs | undefined,
  cursor: string | null,
  scope?: string,
) {
  const selection = useRowSelection(rows, scope, cursor);
  const ohbox = useText("ohbox");
  const first = selection.pickedRows[0];
  useOptionalKeyBindings(
    first && verbs
      ? deleteKeyBindings({
          focused: first,
          label: ohbox("keySelDelete"),
          canDelete: true,
          run: () => {
            if (verbs.bulkVerbs.run("delete", selection.ids)) selection.clear();
          },
        })
      : [],
  );
  return selection;
}
