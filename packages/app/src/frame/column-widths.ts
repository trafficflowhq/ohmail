/**
 * THE PERSON'S COLUMN WIDTHS, through the one store every reader of them shares (`column-store`): the same
 * key, version and shape as the pre-paint stamp reads, so the first frame already stands at the stored
 * widths. A drag writes the two properties live, on the root of the document the columns were drawn in, and keeps
 * the width once the drag rests.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  LIST,
  RAIL,
  applyColumnVars,
  readColumns,
  writeColumns,
  type ColumnState,
} from "@ohmail/app-logic/lists/column-store";

export const KEEP_AFTER_MS = 300;

export interface ColumnWidths {
  readonly rail: number;
  readonly list: number;
  readonly limits: { readonly rail: typeof RAIL; readonly list: typeof LIST };
  set(column: "rail" | "list", width: number | undefined): void;
}

export function useColumnWidths(columns: RefObject<HTMLElement | null>): ColumnWidths {
  const [state, setState] = useState<ColumnState>(() => readColumns());
  const keep = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Names this hook changed since the last save: only these are merged into a fresh read at flush,
   * so a width another tab saved in between survives. */
  const touched = useRef<Set<"rail" | "list">>(new Set());
  useEffect(
    () => () => {
      if (keep.current) clearTimeout(keep.current);
    },
    [],
  );
  const set = useCallback(
    (column: "rail" | "list", width: number | undefined) => {
      setState((was) => {
        const next = { ...was, [column]: width };
        if (width === undefined) delete next[column];
        const root = columns.current?.ownerDocument.documentElement;
        if (root) applyColumnVars(root, next);
        touched.current.add(column);
        if (keep.current) clearTimeout(keep.current);
        keep.current = setTimeout(
          () => {
            const saved = readColumns();
            const merged: ColumnState = { ...saved };
            for (const name of touched.current) {
              const latest = next[name];
              if (latest === undefined) delete merged[name];
              else merged[name] = latest;
            }
            touched.current.clear();
            writeColumns(merged);
          },
          width === undefined ? 0 : KEEP_AFTER_MS,
        );
        return next;
      });
    },
    [columns],
  );
  return {
    rail: state.rail ?? RAIL.dflt,
    list: state.list ?? LIST.dflt,
    limits: { rail: RAIL, list: LIST },
    set,
  };
}
