import { useListWindow } from "@ohmail/app-logic/lists";
import { Rows, type RowListing } from "@ohmail/ui/mail";
import { useRef, type ReactNode, type Ref, type RefObject } from "react";
import { useListStop } from "./list-stop.js";

/** Where a drawn row stands: its slot in the measured column, and its place in its own list as it is said. */
type DrawRow<T> = (item: T, index: number, place: RowListing["place"]) => ReactNode;

/** Which part of a list is drawn, and the room its other rows would take. */
export interface DrawnPart {
  /** The first drawn row's place in its list. */
  readonly start: number;
  /** How many rows the whole list has; absent, a row says no place. */
  readonly total?: number;
  /** The first drawn row's slot in the measured column, where headings share it. */
  readonly slot?: number;
  readonly top?: number;
  readonly bottom?: number;
}

/** The part a window over one whole list draws. */
export const drawnOf = (
  win: { readonly start: number; readonly padTop: number; readonly padBottom: number },
  total: number,
): DrawnPart => ({ start: win.start, total, top: win.padTop, bottom: win.padBottom });

/** The rows of a list that are drawn: one named list, whoever measured it. */
export function RowSlice<T>({
  label,
  items,
  drawn: { start, total, slot = start, top, bottom },
  rowsRef,
  children,
}: {
  label: string;
  items: readonly T[];
  drawn: DrawnPart;
  rowsRef?: Ref<HTMLDivElement>;
  children: DrawRow<T>;
}) {
  return (
    <Rows label={label} rowsRef={rowsRef}>
      {top === undefined ? null : <div aria-hidden data-window-top="" style={{ height: top }} />}
      {items.map((item, offset) =>
        children(
          item,
          slot + offset,
          total === undefined ? undefined : { at: start + offset + 1, of: total },
        ),
      )}
      {bottom ? <div aria-hidden style={{ height: bottom }} /> : null}
    </Rows>
  );
}

/** Each section measures its own rows in the shared scroll column. */
export function WindowRows<T>({
  items,
  label,
  scroller,
  cursor,
  idOf,
  noStop,
  listKey,
  children,
}: {
  items: readonly T[];
  label: string;
  scroller: RefObject<HTMLDivElement | null>;
  cursor: string | null;
  idOf: (item: T) => string;
  /** The items that never take Tab for the list: a heading between the rows, a row on its way out. */
  noStop?: (item: T) => boolean;
  /** Which list this is — the section's words: a changed filter holds nothing of the last list. */
  listKey?: string;
  /** `stop`: this row takes Tab for the list. */
  children: (item: T, index: number, place: RowListing["place"], stop: boolean) => ReactNode;
}) {
  const sectionRef = useRef<HTMLDivElement>(null);
  const at = cursor === null ? -1 : items.findIndex((item) => idOf(item) === cursor);
  const win = useListWindow({
    scrollerRef: scroller,
    sectionRef,
    count: items.length,
    cursor: cursor === null ? undefined : { id: cursor, index: at },
    listKey,
  });
  const drawn = items.slice(win.start, win.end);
  const rows = noStop === undefined ? drawn : drawn.filter((item) => !noStop(item));
  const stop = useListStop(rows.map(idOf), cursor, sectionRef);
  return (
    <RowSlice label={label} rowsRef={sectionRef} items={drawn} drawn={drawnOf(win, items.length)}>
      {(item, index, place) => children(item, index, place, idOf(item) === stop)}
    </RowSlice>
  );
}
