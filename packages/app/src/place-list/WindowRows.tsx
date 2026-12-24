import { useListWindow } from "@ohmail/app-logic/lists";
import { Rows } from "@ohmail/ui/mail";
import { useRef, type ReactNode, type RefObject } from "react";

/** Each section measures its own rows in the shared scroll column. */
export function WindowRows<T>({
  items,
  label,
  scroller,
  cursor,
  idOf,
  listKey,
  children,
}: {
  items: readonly T[];
  label: string;
  scroller: RefObject<HTMLDivElement | null>;
  cursor: string | null;
  idOf: (item: T) => string;
  /** Which list this is — the section's words: a changed filter holds nothing of the last list. */
  listKey?: string;
  children: (item: T, index: number) => ReactNode;
}) {
  const sectionRef = useRef<HTMLDivElement>(null);
  const win = useListWindow({
    scrollerRef: scroller,
    sectionRef,
    count: items.length,
    cursor:
      cursor === null ? undefined : { id: cursor, index: items.findIndex((item) => idOf(item) === cursor) },
    listKey,
  });
  return (
    <Rows label={label} rowsRef={sectionRef}>
      <div aria-hidden data-window-top="" style={{ height: win.padTop }} />
      {items.slice(win.start, win.end).map((item, offset) => children(item, win.start + offset))}
      {win.padBottom > 0 ? <div aria-hidden style={{ height: win.padBottom }} /> : null}
    </Rows>
  );
}
