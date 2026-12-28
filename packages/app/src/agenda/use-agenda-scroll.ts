/**
 * Where the agenda list sits: an open row scrolls into view first; a list that begins on a new day, with
 * nothing open and no span asked for, starts at its top. A refresh at the same day keeps the reader's place.
 */
import { useLayoutEffect, useRef, type RefObject } from "react";

interface Seen {
  readonly first: string;
  readonly open: string | null;
  readonly from: string | undefined;
  readonly node: HTMLDivElement | null;
}

export function useAgendaScroll(
  first: string,
  hasOpenRow: boolean,
  openRow: RefObject<HTMLDivElement | null>,
  scroller: RefObject<HTMLDivElement | null>,
  open: string | null,
  from: string | undefined,
): void {
  const seen = useRef<Seen | null>(null);
  useLayoutEffect(() => {
    const node = hasOpenRow ? openRow.current : null;
    const last = seen.current;
    seen.current = { first, open, from, node };
    if (node) {
      const fresh =
        !last || last.node !== node || last.first !== first || last.open !== open || last.from !== from;
      if (fresh) node.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (last && last.first !== first && open === null && from === undefined && scroller.current)
      scroller.current.scrollTop = 0;
  });
}
