import type { KeyboardEvent, MouseEvent } from "react";
/** Where a menu stands: at its anchor or at a point, flipped and held inside the window. */
import { consumeFirstPress, isComposingKey } from "./composing-key.js";
import { cssPoint, cssRect } from "../ui-zoom.js";

export interface Point {
  x: number;
  y: number;
}
export interface Edges {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export interface Size {
  width: number;
  height: number;
}

/* The room kept to the window's edge, and to the anchor or the point. Not tokens yet. */
/** The room every card that stands by itself keeps to the edge of what holds it. */
export const EDGE = 8;
const GAP = { anchor: 8, point: 2 };
const FOOT = 12;
const FIT_ROUNDING_PX = 1;

export type MenuFit = "whole" | "beside";

/** `n`, held between `low` and `high`; where the two cross, `low` wins. */
export const between = (low: number, high: number, n: number) => Math.max(low, Math.min(high, n));

/**
 * The menu's corner in the window. It opens downwards at the anchor's left edge; upwards when it
 * would leave the window below and there is more room above; and it never comes nearer than 8 to
 * an edge.
 */
export function placeMenu(
  at: Edges | Point,
  menu: Size,
  stage: Size,
  how: { up?: boolean; right?: boolean; fit?: MenuFit } = {},
): { left: number; top: number; up: boolean; maxHeight?: number } {
  const point = "x" in at;
  const r = point ? { left: at.x, right: at.x, top: at.y, bottom: at.y } : at;
  const gap = point ? GAP.point : GAP.anchor;
  const left = between(EDGE, stage.width - menu.width - EDGE, how.right ? r.right - menu.width : r.left);
  if (how.fit) {
    const viewportHeight = Math.max(0, stage.height - EDGE * 2);
    const above = r.top - gap - EDGE;
    const below = stage.height - EDGE - r.bottom - gap;
    const allowance = how.fit === "beside" ? FIT_ROUNDING_PX : 0;
    const up =
      how.up === true ||
      (menu.height > below + allowance &&
        (menu.height <= above + allowance || (how.fit === "beside" && above > below)));
    const side = up ? above : below;
    const limit =
      how.fit === "beside" && side > 0 && menu.height > side + allowance
        ? Math.min(side, viewportHeight)
        : viewportHeight;
    const height = Math.min(menu.height, limit);
    const top = between(EDGE, stage.height - height - EDGE, up ? r.top - height - gap : r.bottom + gap);
    return { left, top, up, ...(height < menu.height ? { maxHeight: limit } : {}) };
  }
  const up =
    how.up === true || (r.bottom + menu.height + FOOT > stage.height && r.top > stage.height - r.bottom);
  const top = between(
    EDGE,
    stage.height - menu.height - EDGE,
    up ? r.top - menu.height - gap : r.bottom + gap,
  );
  return { left, top, up };
}

/**
 * What a thing with a context menu listens for: a right click opens at the pointer; the menu key
 * and Shift+F10 open at the thing itself. Spread it on the element.
 */
/** The second key that opens a context menu, held with Shift; also a keyboard chord name for browser tests. */
export const MENU_KEY = "F10";
export const MENU_KEY_CHORD = `Shift+${MENU_KEY}`;

type ContextKey = {
  key: string;
  shiftKey: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
};

export function isContextMenuKey(e: ContextKey): boolean {
  if (isComposingKey(e.nativeEvent ?? e)) return false;
  if (e.altKey || e.ctrlKey || e.metaKey) return false;
  return e.key === "ContextMenu" || (e.key === MENU_KEY && e.shiftKey);
}

/** Text fields, whose menu is the system's (Paste, spelling). */
export const TEXT_FIELDS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

export function isNativeMenuControl(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest(`${TEXT_FIELDS}, .oh-over`);
}

function selectionUnder(
  target: Element,
  selection: Selection | null = target.ownerDocument.getSelection(),
): boolean {
  if (!selection || selection.isCollapsed) return false;
  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i);
    if (!range.collapsed && range.intersectsNode(target)) return true;
  }
  return false;
}

export function keepsNativeContextMenu(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (isNativeMenuControl(target)) return true;
  return selectionUnder(target);
}

/* WebKit on macOS selects the word under the pointer (a link's whole text) just before it sends a context click. That
   selection is not the person's, so a surface notes what was selected as the press began. */
const pressNotes = new WeakMap<EventTarget, boolean>();

/** A surface's mousedown, in the capture phase: may WebKit pick a word for this context click? */
export function noteContextPress(event: {
  button: number;
  ctrlKey: boolean;
  currentTarget: EventTarget | null;
  target?: EventTarget | null;
}): void {
  const surface = event.currentTarget;
  if (!(surface instanceof Element)) return;
  const contextClick = event.button === 2 || (event.button === 0 && event.ctrlKey);
  const under = event.target;
  // What matters is the word under the pointer, not the whole surface: a press on the sender with
  // the subject selected elsewhere is not the person's selection.
  const spot = under instanceof Element && surface.contains(under) ? under : surface;
  const selection = contextClick ? surface.ownerDocument.getSelection() : null;
  pressNotes.set(surface, !!selection && !selectionUnder(spot, selection));
}

/** Drop the note a surface's press left, where the click was answered without it. */
export function forgetContextPress(surface: EventTarget | null): void {
  if (surface !== null) pressNotes.delete(surface);
}

type PressEvent = { target: EventTarget | null; currentTarget: EventTarget | null };

/** Text the person selected under the pointer keeps the native menu; a word WebKit picked for this click is cleared. */
export function ownSelectionOnPress(event: PressEvent): boolean {
  const picked = event.currentTarget !== null && pressNotes.get(event.currentTarget) === true;
  forgetContextPress(event.currentTarget);
  const target = event.target;
  if (!(target instanceof Element) || !selectionUnder(target)) return false;
  const selection = target.ownerDocument.getSelection();
  if (!selection || selection.rangeCount > 1) return true;
  if (!picked) return true;
  selection.removeAllRanges();
  return false;
}

/**
 * Fields and text the person selected keep the native menu. A word WebKit picked for this click is cleared, and the
 * surface's own menu opens.
 */
export function keepsNativeMenuOnPress(event: PressEvent): boolean {
  if (!isNativeMenuControl(event.target)) return ownSelectionOnPress(event);
  forgetContextPress(event.currentTarget);
  return true;
}

export function contextTrigger(open: (at: Point | Element) => void): {
  onContextMenu: (e: { preventDefault(): void; clientX: number; clientY: number }) => void;
  onKeyDown: (e: ContextKey & { repeat: boolean; currentTarget: Element; preventDefault(): void }) => void;
} {
  return {
    onContextMenu: (e) => {
      e.preventDefault();
      open(cssPoint(e));
    },
    onKeyDown: (e) => {
      if (!isContextMenuKey(e)) return;
      if (consumeFirstPress(e)) open(e.currentTarget);
    },
  };
}

/** A mail control keeps the native menu for fields and selected text. */
export function mailContextTrigger<T extends HTMLElement>(
  open?: (at: Point | Element, opener: HTMLElement) => void,
) {
  return {
    onMouseDownCapture: open ? noteContextPress : undefined,
    onContextMenu: open
      ? (e: MouseEvent<T>) => {
          const keep = keepsNativeMenuOnPress(e);
          if (e.defaultPrevented || keep) return;
          const hit = e.target instanceof Element ? e.target.closest("button, [tabindex]") : null;
          // A tabindex outside this head (a card wrapper) is not an opener here.
          const opener = hit instanceof HTMLElement && e.currentTarget.contains(hit) ? hit : null;
          // Two queries: one comma selector would pick the earliest match, not the menu button.
          const fallback =
            e.currentTarget.querySelector<HTMLElement>('button[aria-haspopup="menu"]:not(:disabled)') ??
            e.currentTarget.querySelector<HTMLElement>("button:not(:disabled)");
          contextTrigger((at) =>
            open(at, opener instanceof HTMLElement ? opener : (fallback ?? e.currentTarget)),
          ).onContextMenu(e);
        }
      : undefined,
    onKeyDown: open
      ? (e: KeyboardEvent<T>) => {
          if (e.defaultPrevented || keepsNativeContextMenu(e.target)) return;
          const opener = e.target instanceof HTMLElement ? e.target : e.currentTarget;
          contextTrigger(() => open(opener, opener)).onKeyDown(e);
        }
      : undefined,
  };
}

function reportClearance(report: Element, menu: Edges): number {
  const r = cssRect(report);
  return r.bottom > r.top &&
    r.right > menu.left &&
    r.left < menu.right &&
    r.bottom > menu.top &&
    r.top < menu.bottom
    ? menu.bottom - r.top
    : 0;
}

/** Raise a foot sheet clear of a report only when their unshifted footprints intersect. */
export function clearMenuReport(el: HTMLElement, stage: Edges, report: Element | null): void {
  el.style.removeProperty("--oh-menu-clearance");
  if (!report) return;
  const left = stage.left + el.offsetLeft;
  const top = stage.top + el.offsetTop;
  const clearance = reportClearance(report, {
    left,
    top,
    right: left + el.offsetWidth,
    bottom: top + el.offsetHeight,
  });
  if (clearance) el.style.setProperty("--oh-menu-clearance", `${clearance}px`);
}

/** Keep an anchored menu's horizontal alignment and scroll if the report leaves less room above it. */
export function placeMenuAboveReport(
  position: ReturnType<typeof placeMenu>,
  menu: Size,
  stage: Edges,
  report: Element,
): void {
  const height = Math.min(menu.height, position.maxHeight ?? menu.height);
  const left = stage.left + position.left;
  const top = stage.top + position.top;
  const clearance = reportClearance(report, {
    left,
    top,
    right: left + menu.width,
    bottom: top + height,
  });
  if (!clearance) return;
  const bottom = position.top + height - clearance - EDGE;
  position.top = Math.max(EDGE, bottom - height);
  if (height > bottom - EDGE) position.maxHeight = Math.max(0, bottom - EDGE);
}

/** Keep a placed menu aligned as its space, content or anchor moves. */
export function watchMenuPosition(
  stage: HTMLElement,
  position: () => void,
  targets: readonly (Element | null | undefined)[],
  anchor?: () => Element | null,
): () => void {
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(position) : null;
  for (const target of targets) if (target) observer?.observe(target);
  const window = stage.ownerDocument.defaultView;
  const followAnchor = (event: Event) => {
    if (event.target instanceof Node && event.target.contains(anchor?.() ?? null)) position();
  };
  window?.addEventListener("resize", position);
  if (anchor) window?.addEventListener("scroll", followAnchor, true);
  return () => {
    observer?.disconnect();
    window?.removeEventListener("resize", position);
    if (anchor) window?.removeEventListener("scroll", followAnchor, true);
  };
}
