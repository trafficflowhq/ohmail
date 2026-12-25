import { useLayoutEffect, useRef } from "react";
import { useListWindow } from "@ohmail/app-logic/lists";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";

/** Follow a new selection when its row is outside the mounted slice. */
export function useCursorWindow(
  rows: readonly { readonly id: string }[],
  cursorIndex: number,
  cursor: string | null,
  /** Which list this is — the place's words: a changed filter holds nothing of the last list. */
  listKey?: string,
) {
  const scroller = useRef<HTMLDivElement>(null);
  const window = useListWindow({
    scrollerRef: scroller,
    count: rows.length,
    slotOf: (id) => rows.findIndex((row) => row.id === id),
    listKey,
  });
  const reveal = useStableCallback((index: number) => {
    const node = scroller.current;
    if (!node || index < 0 || (index >= window.start && index < window.end)) return;
    node.scrollTop = Math.max(0, window.offsetOf(index) - window.rowHeight);
    node.dispatchEvent(new Event("scroll"));
  });
  /* Only a cursor that went to another row is followed: rows taken above it change its index, not its letter. */
  const shown = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (cursor === null) {
      /* A cleared selection lets the same row be revealed again when it is chosen anew. */
      shown.current = null;
      return;
    }
    if (cursorIndex < 0 || shown.current === cursor) return;
    shown.current = cursor;
    reveal(cursorIndex);
  }, [cursor, cursorIndex, reveal]);
  return { scroller, window };
}
