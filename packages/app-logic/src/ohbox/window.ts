/**
 * The Ohbox's list window: one index space for both groups and the label between them, and the reveal that brings a
 * selection the window has not mounted on screen.
 */
import { useEffect, useRef, type RefObject } from "react";
import type { OhboxRow as OhboxRowGroup } from "@ohmail/client-engine";
import { useQuickState } from "../lists/quick-find.js";
import { revealInScroller, useListWindow, type ListWindow } from "../lists/list-window.js";
import { useStagedRowReveal, type StagedCursor } from "./staged-cursor.js";
import type { OhboxListInput, OhboxListModel } from "./types.js";

/** The model's fields the window answers. */
export type OhboxWindowModel = Pick<
  OhboxListModel,
  | "listScrollerRef"
  | "win"
  | "newBase"
  | "newCount"
  | "prevCount"
  | "prevLabelAt"
  | "prevBase"
  | "newFrom"
  | "newTo"
  | "prevFrom"
  | "prevTo"
  | "showNewLabel"
  | "showPrevLabel"
>;

/** The window, and a row's place in its index space. */
export interface OhboxWindow {
  model: OhboxWindowModel;
  windowIndexOf: (rowIdx: number) => number;
}

export function useOhboxWindow(groupedNew: OhboxRowGroup[], groupedPrev: OhboxRowGroup[]): OhboxWindow {
  /**
   * The list is a window over `[New for you, Earlier]`: a mirror window still holds thousands
   * of rows, and grouped `.map(row)` mounted every accepted row — the unbounded cost
   * History was windowed for. The two groups keep their own `role="listbox"` containers, each
   * rendering its share of the window with reserved height above and below. The Ohbox writes no `\Seen` on scroll (read-state is the
   * dwell), so no observer re-scan is needed; the split reader reads `selected` from `all` by
   * id, so a pick survives its row scrolling out. Resurfaced rows are not windowed — a small
   * pinned set rendered whole at the top.
   */
  const listScrollerRef = useRef<HTMLDivElement>(null);
  /**
   * ONE INDEX SPACE FOR BOTH GROUPS AND THE LABEL BETWEEN THEM: "New", its rows, "Earlier", its
   * rows. The label is an item with its own measured height, so it is reserved where it stands
   * instead of appearing and vanishing with the slice — which shifted everything below it by a
   * label each time the window crossed the boundary. `useListWindow` measures whatever carries
   * `data-index`, so both labels and every mounted row are in the sums.
   */
  const newCount = groupedNew.length;
  const prevCount = groupedPrev.length;
  const newBase = newCount > 0 ? 1 : 0;
  const prevLabelAt = newBase + newCount;
  const prevBase = prevLabelAt + (prevCount > 0 ? 1 : 0);
  /* ONE LAZY MAP PER RENDER, filled when first asked: a walk of every row per lookup read the whole
     list once more for each row a batch of arrivals left in view. Each row's slot is recorded at its
     open target and at every member, first occurrence winning. Nothing is walked until asked. */
  let slots: Map<string, number> | undefined;
  const slotOf = (id: string): number => {
    if (!slots) {
      const map = new Map<string, number>();
      const record = (rows: OhboxRowGroup[], base: number): void => {
        rows.forEach((row, i) => {
          const open = row.openTarget;
          if (!map.has(open.id)) map.set(open.id, base + i);
          for (const m of row.members) if (!map.has(m.id)) map.set(m.id, base + i);
        });
      };
      const groups = [
        [groupedNew, newBase],
        [groupedPrev, prevBase],
      ] as const;
      for (const [rows, base] of groups) record(rows, base);
      slots = map;
    }
    return slots.get(id) ?? -1;
  };
  /* The Ohbox's own words: a changed filter makes the list another list, and nothing of the last
     one is held into it. Letters arriving or put away keep holding, as they always have. */
  const { words } = useQuickState("ohbox");
  const win = useListWindow({
    scrollerRef: listScrollerRef,
    count: prevBase + prevCount,
    scrollStep: 4,
    slotOf,
    listKey: words,
  });
  const clamp = (i: number, hi: number): number => Math.min(Math.max(i, 0), hi);
  const newFrom = clamp(win.start - newBase, newCount);
  const newTo = clamp(win.end - newBase, newCount);
  const prevFrom = clamp(win.start - prevBase, prevCount);
  const prevTo = clamp(win.end - prevBase, prevCount);
  const showNewLabel = newCount > 0 && win.start === 0;
  const showPrevLabel = prevCount > 0 && win.start <= prevLabelAt && win.end > prevLabelAt;
  /** A row's place among `[...groupedNew, ...groupedPrev]`, in the window's own index space. */
  const windowIndexOf = (rowIdx: number): number =>
    rowIdx < newCount ? newBase + rowIdx : prevBase + (rowIdx - newCount);
  return {
    model: {
      listScrollerRef,
      win,
      newBase,
      newCount,
      prevCount,
      prevLabelAt,
      prevBase,
      newFrom,
      newTo,
      prevFrom,
      prevTo,
      showNewLabel,
      showPrevLabel,
    },
    windowIndexOf,
  };
}

/** What the reveal reads: the selection, how a row is found, and where it stands in the window. */
export interface RevealParts {
  input: OhboxListInput;
  listScrollerRef: RefObject<HTMLDivElement | null>;
  win: ListWindow;
  rowIndexOf: (id: string | null) => number;
  groupedResurfaced: OhboxRowGroup[];
  windowIndexOf: (rowIdx: number) => number;
  staged: StagedCursor;
}

export function useRevealSelection(parts: RevealParts): void {
  const { input, listScrollerRef, staged } = parts;
  const { selectedId } = input;
  const atFire = useRef(parts);
  atFire.current = parts;
  useStagedRowReveal(
    staged,
    listScrollerRef,
    (scroller, id) => findRow(scroller, input.rowSelector, id),
    (id) => {
      const index = revealIndex(parts, id);
      if (index !== null) parts.win.scrollTo(index);
    },
  );
  // Search arrivals and other direct selections still reveal the committed row. A letter that is only named again
  // (the rows picked beside it were moved) was revealed when it was opened: the list stays where the person is.
  // Once closed it is forgotten, so a link to the same letter brings its row back into view.
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const scroller = listScrollerRef.current;
    if (!selectedId) shown.current = null;
    if (!selectedId || !scroller || shown.current === selectedId) return;
    shown.current = selectedId;
    const current = atFire.current;
    const mounted = findRow(scroller, current.input.rowSelector, selectedId);
    if (mounted) revealInScroller(scroller, mounted);
    else {
      const index = revealIndex(current, selectedId);
      if (index !== null)
        scroller.scrollTop = Math.max(0, current.win.offsetOf(index) - scroller.clientHeight / 2);
    }
  }, [selectedId, listScrollerRef]);
}

function revealIndex({ rowIndexOf, groupedResurfaced, windowIndexOf, win }: RevealParts, id: string) {
  const row = rowIndexOf(id) - groupedResurfaced.length;
  if (row < 0) return null;
  const index = windowIndexOf(row);
  return index < win.start || index >= win.end ? index : null;
}

function findRow(scroller: HTMLElement, selector: string, id: string): HTMLElement | null {
  const rows = [...scroller.querySelectorAll<HTMLElement>(selector)];
  return (
    rows.find((r) => r.dataset.id === id) ??
    rows.find((r) => (r.dataset.ids ?? "").split(" ").includes(id)) ??
    null
  );
}
