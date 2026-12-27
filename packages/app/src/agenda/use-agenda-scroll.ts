/**
 * Where the agenda list sits: an open row scrolls into view first; a list that begins on a new day, with
 * nothing open and no span asked for, starts at its top. A refresh at the same day keeps the reader's place.
 */
import { useLayoutEffect, useRef, type RefObject } from "react";

export function useAgendaScroll(
  first: string,
  hasOpenRow: boolean,
  openRow: RefObject<HTMLDivElement | null>,
  scroller: RefObject<HTMLDivElement | null>,
  open: string | null,
  from: string | undefined,
): void {
  const seenFirst = useRef(first);
  useLayoutEffect(() => {
    const moved = seenFirst.current !== first;
    seenFirst.current = first;
    if (hasOpenRow) {
      openRow.current?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (moved && open === null && from === undefined && scroller.current) scroller.current.scrollTop = 0;
  }, [first, open, from, hasOpenRow, openRow, scroller]);
}
