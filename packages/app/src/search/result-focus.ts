import { useLayoutEffect, useRef, type FocusEvent } from "react";
import { pageModal } from "@ohmail/app-logic/session/modal-gate";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { useReplacementFocus } from "@ohmail/ui/base";

const ROW = ":is(.oh-row-open, .oh-row[tabindex])";
const rowOf = (scroller: HTMLElement, id: string): HTMLElement | null =>
  [...scroller.querySelectorAll<HTMLElement>("[data-hit]")]
    .find((hit) => hit.dataset.hit === id)
    ?.querySelector<HTMLElement>(ROW) ?? null;
/** The row the list marks as the open one: its id may be the matching letter, not the open one. */
const currentRow = (scroller: HTMLElement): HTMLElement | null =>
  scroller.querySelector<HTMLElement>(`.sr-hit[aria-current] ${ROW}`);

/**
 * THE KEYBOARD'S PLACE IN THE RESULTS follows the letter that opens and closes beside them. A letter opened from
 * another list's field stands here before its row does (an older one is found on the server first): the row is owed
 * the focus until it comes, unless the person presses or anything takes the focus before. A dialog only puts it off:
 * nothing done in one counts.
 */
export function useSearchResultFocus(
  openId: string | null,
  beside: boolean,
  scrollerRef: SearchListModel["scrollerRef"],
  boxRef: SearchListModel["boxRef"],
): ReturnType<typeof useReplacementFocus> {
  const previousOpen = useRef(openId);
  const owed = useRef<string | null>(beside ? openId : null);
  useLayoutEffect(() => {
    const before = previousOpen.current;
    previousOpen.current = openId;
    const scroller = scrollerRef.current;
    if (before === openId || !scroller) return;
    owed.current = openId !== null && beside && rowOf(scroller, openId) === null ? openId : null;
    /* A dialog on screen owns the focus: moving it to a row behind would land it outside the dialog. */
    if (pageModal(scroller.ownerDocument) !== null) return;
    const focused = scroller.ownerDocument.activeElement;
    // Focus inside the whole list — the filter header or the results — stays put.
    const list = scroller.closest<HTMLElement>("[data-filter-list]") ?? scroller;
    const inside = focused !== scroller && list.contains(focused);
    if (openId === null && before !== null && focused !== boxRef.current && !inside) {
      (rowOf(scroller, before) ?? currentRow(scroller) ?? boxRef.current)?.focus({ preventScroll: true });
    } else if (openId !== null && beside) {
      if (focused === boxRef.current || (before !== null && focused === rowOf(scroller, before))) {
        (rowOf(scroller, openId) ?? currentRow(scroller))?.focus({ preventScroll: true });
      }
    }
  }, [openId, beside, scrollerRef, boxRef]);
  // After every render: the row may come with any of them.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null || owed.current === null) return;
    const page = scroller.ownerDocument;
    if (pageModal(page) !== null) return;
    if (page.activeElement !== page.body) return void (owed.current = null);
    const row = rowOf(scroller, owed.current) ?? currentRow(scroller);
    if (row === null) return;
    owed.current = null;
    row.focus({ preventScroll: true });
  });
  useLayoutEffect(() => {
    const page = scrollerRef.current?.ownerDocument;
    if (page === undefined) return;
    const drop = (): void => {
      if (owed.current !== null && pageModal(page) === null) owed.current = null;
    };
    const used = ["keydown", "pointerdown", "focusin"] as const;
    for (const act of used) page.addEventListener(act, drop, true);
    return () => {
      for (const act of used) page.removeEventListener(act, drop, true);
    };
  }, [scrollerRef]);
  /* The walk's press hands its place to the scroller when its line unmounts; a dialog keeps the focus. */
  const hold = useReplacementFocus(scrollerRef, (host) =>
    pageModal(host.ownerDocument) === null ? host : undefined,
  );
  const keeps = (event: FocusEvent): void => {
    const press = event.target;
    if (!(press instanceof HTMLElement)) return;
    if (event.currentTarget.contains(press) && press.matches(".oh-listline button")) hold.onFocus(event);
  };
  return { onBlur: hold.onBlur, onFocus: keeps };
}
