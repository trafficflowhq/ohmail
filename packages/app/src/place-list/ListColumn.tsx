/**
 * A list place's column: its head, then its own scroller; on a phone's width the rows lie on one sheet. Every list
 * beside the reading column stands in it (the list places, the streams, the piles, Drafts). Under a finger the list
 * pulled down at its top is the mail ground's Pull new mail, as on the Ohbox.
 */
import { useCallback, useEffect, useRef, type ReactNode, type Ref } from "react";
import { Sheet } from "@ohmail/ui/mail";
import type { LayoutPlan } from "../frame/contract.js";
import { ListTouch, useGroundPull } from "../touch/index.js";
import "./place-list.css";

/** A letter's row under the column's scroller, by the id it carries (never an id spelled into a selector). */
export function cursorRowOf(scroller: HTMLElement, id: string): HTMLElement | null {
  for (const row of scroller.querySelectorAll<HTMLElement>(".oh-row[data-id]"))
    if (row.dataset.id === id) return row;
  return null;
}

/** A row's small button (one of its verbs): the keys follow it like the row's own, unless its menu is open. */
const ROW_BUTTON = '.oh-row-slot button:not([aria-expanded="true"])';

/** The row a small button stands in: the slot's own row. */
export function buttonRow(el: HTMLElement): HTMLElement | null {
  return el.closest<HTMLElement>(".oh-row-slot")?.querySelector<HTMLElement>(".oh-row[data-id]") ?? null;
}

/**
 * THE CURSOR's ROW STAYS IN VIEW, AND THE KEYBOARD GOES WITH IT: a step by key scrolls nothing by itself, so the row
 * the cursor went to is brought to the nearest edge; a keyboard that stood on a row of this list, on the list
 * itself, or on a small button of a row that is no longer the one moves to that row. Focus anywhere else (a field,
 * the reading column, the page), on a small button whose menu is open, or on the cursor row's own small button is
 * never taken. The same row named again was in view when the cursor went to it: the list stays where the person has
 * scrolled since.
 */
export function useCursorRowInView(
  cursor: string | null,
  scroller: { readonly current: HTMLDivElement | null },
): void {
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const el = scroller.current;
    if (cursor === null || el === null) return;
    const row = cursorRowOf(el, cursor);
    if (row === null) return;
    const again = shown.current === cursor;
    shown.current = cursor;
    if (!again && typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
    const held = el.ownerDocument.activeElement;
    if (!(held instanceof HTMLElement) || held === row) return;
    const onButton =
      el.contains(held) && held.matches(ROW_BUTTON) && buttonRow(held) !== row && buttonRow(held) !== null;
    if (held === el || onButton || (el.contains(held) && held.matches(".oh-row-open")))
      row.querySelector<HTMLElement>(".oh-row-open")?.focus({ preventScroll: true });
  }, [cursor, scroller]);
}

export function ListColumn({
  head,
  foot,
  plan,
  phoneListPadding,
  label,
  cursor = null,
  showEdges = false,
  rootRef,
  scrollerRef,
  manualScrollAnchor,
  picking,
  children,
}: {
  head: ReactNode;
  foot?: ReactNode;
  plan: LayoutPlan;
  /** Extra clearance for a phone list's last row, such as the navigation dock. */
  phoneListPadding?: "top" | "dock";
  /** Names the column as a region, where the place has no other name for it. */
  label?: string;
  /** The cursor's row among the column's rows, where the list walks by key: kept in view, the keyboard with it. */
  cursor?: string | null;
  showEdges?: boolean;
  rootRef?: Ref<HTMLDivElement>;
  scrollerRef?: Ref<HTMLDivElement>;
  /** The list compensates for the rows its window inserts or remeasures. */
  manualScrollAnchor?: boolean;
  /** Rows are being picked: a finger neither swipes one nor pulls the list. */
  picking?: boolean;
  children: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  /* The column's own hold of its scroller, beside the one a place asks for. */
  const setScroller = useCallback(
    (el: HTMLDivElement | null) => {
      scroller.current = el;
      if (typeof scrollerRef === "function") scrollerRef(el);
      else if (scrollerRef) scrollerRef.current = el;
    },
    [scrollerRef],
  );
  useCursorRowInView(cursor, scroller);
  /* The ground's one flight: the rail's foot, the list's head and this pull press the same binding. */
  const pull = useGroundPull();
  useEffect(() => {
    const el = scroller.current;
    const column = el?.parentElement;
    if (!showEdges || !el || !column) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      column.toggleAttribute("data-scrolled", el.scrollTop > 0);
      column.toggleAttribute("data-more-below", el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(read);
    };
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    const watchSizes = () => {
      sizes?.disconnect();
      sizes?.observe(el);
      for (const child of el.children) sizes?.observe(child);
    };
    const children = new MutationObserver(() => {
      watchSizes();
      schedule();
    });
    children.observe(el, { childList: true });
    watchSizes();
    read();
    el.addEventListener("scroll", schedule, { passive: true });
    return () => {
      el.removeEventListener("scroll", schedule);
      sizes?.disconnect();
      children.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
      column.removeAttribute("data-scrolled");
      column.removeAttribute("data-more-below");
    };
  }, [showEdges]);
  return (
    <div
      className="pl-list"
      data-scroll-edges={showEdges ? "" : undefined}
      ref={rootRef}
      role={label === undefined ? undefined : "region"}
      aria-label={label}
    >
      {head}
      <div
        className="pl-scroll"
        ref={setScroller}
        tabIndex={-1}
        data-manual-anchor={manualScrollAnchor ? "" : undefined}
      >
        <ListTouch scroller={scroller} run={false} pull={pull} off={picking}>
          {plan.device === "phone" ? (
            <div className="pl-page">
              <Sheet kind="plain" phoneListPadding={phoneListPadding}>
                {children}
              </Sheet>
            </div>
          ) : (
            children
          )}
        </ListTouch>
      </div>
      {foot}
    </div>
  );
}
