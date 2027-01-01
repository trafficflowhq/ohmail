import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Walk } from "@ohmail/client-engine";
import { cssRect } from "../geometry/index.js";
import { THREAD_DOM, letterBodyIsReady, viewOf, type ThreadDomNames } from "../reading/reader-seen.js";
import { scrollProgrammatically, stampLive } from "../session/programmatic-scroll.js";

export const LANDING_ROOM = "--oh-thread-landing-room";
/** How far under the column's top (under its head, where one stays there) an open puts the message's top. */
export const OPEN_GAP_PX = 14;
/** Far enough above the last letter to show the shortcut to it. */
export const END_FAR_PX = 240;

export function measureLanding(
  scroller: HTMLElement,
  landing: { top: number; letter: HTMLElement } | undefined,
  heldTop: number | null,
  {
    keepLanding,
    newestFirst,
    bodyChanged,
    line,
    last = false,
  }: {
    keepLanding: boolean;
    newestFirst: boolean;
    bodyChanged: boolean;
    line: number;
    /** The landing is the open's, on the conversation's last letter. */
    last?: boolean;
  },
): { max: number; top: number | null } {
  const firstTop = keepLanding ? heldTop : null;
  let max = scrollMax(scroller);
  if (keepLanding && firstTop === null && scroller.style.getPropertyValue(LANDING_ROOM) !== "") {
    // The person may still be standing in the padded part of the scroll range.
    max = keepLandingRoom(scroller, scroller.scrollTop, max);
  }
  if (!landing || !Number.isFinite(landing.top)) return { max, top: firstTop };

  const { letter, top } = landing;
  if (last && keepLanding && (firstTop !== null || letterBodyIsReady(letter))) {
    // Once its body is in, the last letter rests on the panel while it is shorter than the column, as a hand scroll
    // to the end leaves it, with no room kept under it; taller, it stays on the reading line. Until then it waits on
    // the reading line like any landing.
    const natural = max - (Number.parseFloat(scroller.style.getPropertyValue(LANDING_ROOM)) || 0);
    const wanted = Math.min(Math.max(0, top - line), natural);
    max = keepLandingRoom(scroller, wanted, max);
    // Always stamped: with no room under it, a shorter conversation can already have clamped the scroll at the end,
    // and that scroll is the landing's, never the person's.
    scrollProgrammatically(scroller, Math.min(max, wanted));
    return { max, top: top - scroller.scrollTop };
  }
  const clearance = firstTop ?? line;
  const wanted = firstTop === null && newestFirst && keepLanding ? 0 : Math.max(0, top - clearance);
  // The room is kept while the opening still aims too: the letters above stand at their floor
  // until their frames load, and a range cut that short would draw the letter low, then snap.
  if (keepLanding) max = keepLandingRoom(scroller, wanted, max);
  // WebKit truncates fractional scroll positions. Land a linked stream reply on the nearest pixel.
  const next = Math.min(max, keepLanding ? wanted : Math.round(wanted));
  // A body shrink can already have clamped scrollTop before we read it. Stamp that scroll too.
  if (bodyChanged || Math.abs(next - scroller.scrollTop) > 0.5) scrollProgrammatically(scroller, next);
  // Keep aiming at the reading line until the body arrives, then hold the visible landing.
  const ready = keepLanding && firstTop === null && letterBodyIsReady(letter);
  return { max, top: ready ? top - scroller.scrollTop : firstTop };
}

function scrollMax(scroller: HTMLElement): number {
  return Math.max(0, scroller.scrollHeight - scroller.clientHeight);
}

/** A shorter final letter can reduce the scroll range below the held reading position. */
function keepLandingRoom(scroller: HTMLElement, wanted: number, max: number): number {
  const current = Number.parseFloat(scroller.style.getPropertyValue(LANDING_ROOM)) || 0;
  const needed = Math.max(0, Math.ceil(wanted - max + current));
  if (needed === current) return max;
  if (needed === 0) scroller.style.removeProperty(LANDING_ROOM);
  else scroller.style.setProperty(LANDING_ROOM, `${needed}px`);
  return scrollMax(scroller);
}

/** The gap below the scroller’s sticky heading, or below its top on a phone. */
export function openingClearance(scroller: HTMLElement, names: ThreadDomNames, scrollerTop: number): number {
  const head = names.head === undefined ? null : scroller.querySelector<HTMLElement>(names.head);
  const win = scroller.ownerDocument.defaultView;
  if (head === null || win === null) return OPEN_GAP_PX;
  return win.getComputedStyle(head).position === "sticky"
    ? Math.max(0, cssRect(head).bottom - scrollerTop) + OPEN_GAP_PX
    : OPEN_GAP_PX;
}

/** Reserve the previous letter boxes until the remounted bodies get their first measurement. */
export function useReturnGeometry(port: HTMLElement | null, heights?: ReadonlyMap<string, number>) {
  // Letter draws the body in a transition after its head. Release the boxes with that transition.
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    if (heights && port) startTransition(() => setDrawn(true));
  }, [port, heights]);
  useLayoutEffect(() => {
    if (!port || !heights || drawn) return;
    const held: HTMLElement[] = [];
    for (const letter of port.querySelectorAll<HTMLElement>("[data-conv-id]")) {
      const height = heights.get(letter.dataset.convId!);
      if (height) {
        letter.style.minHeight = `${height}px`;
        held.push(letter);
      }
    }
    return () => {
      for (const letter of held) letter.style.removeProperty("min-height");
    };
  }, [port, heights, drawn]);
}

export function threadLayout(
  scroller: HTMLElement,
  scope: HTMLElement,
  options: {
    names?: ThreadDomNames;
    scale?: (port: HTMLElement) => number;
    heights?: Map<string, number>;
  },
) {
  const { names = THREAD_DOM, heights } = options;
  const top0 = cssRect(scroller).top;
  const v = viewOf(scroller, names);
  const at = conversationTops(scope, top0, scroller.scrollTop, options.scale?.(scroller) ?? 1);
  if (heights && v.bottom > v.top) {
    heights.clear();
    for (const [id, box] of at) heights.set(id, box.bottom - box.top);
  }
  return {
    line: openingClearance(scroller, names, top0),
    at,
    view: Math.max(0, v.bottom - v.top),
    farEdge: Math.max(END_FAR_PX, scroller.clientHeight / 2),
  };
}

export function threadOpeningAt(
  { at, line, view }: Pick<ReturnType<typeof threadLayout>, "at" | "line" | "view">,
  ids: readonly string[],
  pin: { current: string | null },
  landingTop: { current: number | null },
  {
    anchored,
    resume,
    newestFirst,
  }: {
    anchored: boolean;
    resume?: { readonly square: string; readonly offset: number };
    newestFirst: boolean;
  },
) {
  const saved = anchored && resume && ids.includes(resume.square) ? at.get(resume.square) : undefined;
  const aiming = anchored && (ids.length > 1 || saved !== undefined) && view > 0;
  if (aiming && resume && saved) pin.current = resume.square;
  else if (aiming && (pin.current === null || !ids.includes(pin.current))) {
    pin.current = ids.at(newestFirst ? 0 : -1) ?? null;
    landingTop.current = null;
  }
  const pinned = pin.current === null ? -1 : ids.indexOf(pin.current);
  const landing = aiming && pinned >= 0 ? at.get(pin.current ?? "") : undefined;
  // A window that shrank below the saved offset leaves the letter under the screen: ask for the reading line instead.
  const asked = resume && resume.offset >= view ? line : resume?.offset;
  const restoredOffset =
    aiming && resume && saved && asked !== undefined
      ? Math.max(asked, line - (saved.bottom - saved.top) + 1)
      : undefined;
  return { pinned, landing, restoredOffset };
}

function conversationTops(scope: HTMLElement, top0: number, scrollTop: number, scale: number) {
  const at = new Map<string, { top: number; bottom: number; letter: HTMLElement }>();
  const position = (y: number) => scrollTop + (y - top0) / scale;
  for (const letter of scope.querySelectorAll<HTMLElement>("[data-conv-id]")) {
    const rect = cssRect(letter);
    at.set(letter.dataset.convId ?? "", { top: position(rect.top), bottom: position(rect.bottom), letter });
  }
  return at;
}

export function useThreadPosition(
  scroller: HTMLElement | null,
  keepLanding: boolean,
  releaseOpening: () => void,
  pin: { current: string | null },
  ids?: { current: readonly string[] },
) {
  const walk = useRef<Walk | null>(null);
  const layout = useRef<ReturnType<typeof threadLayout> | null>(null);
  const readingAnchor = useRef<ReadingAnchor | null>(null);
  const anchorPending = useRef(false);
  const rememberReadingAnchor = useCallback(
    (preferred?: string, held?: ReadingAnchor | null) => {
      anchorPending.current = false;
      if (!keepLanding || !scroller || !layout.current) return;
      const { at, line, view } = layout.current;
      const next = readingAnchorAt(at, line, view, scroller, preferred);
      // A letter just held keeps its place: re-read off a scroll WebKit rounded, it would creep at every change above.
      readingAnchor.current =
        held && next?.id === held.id ? { ...next, offset: held.offset, text: held.text ?? next.text } : next;
    },
    [scroller, keepLanding],
  );
  const rememberHandScroll = useCallback(() => {
    if (!scroller || !walk.current) return;
    pin.current = null;
    rememberReadingAnchor(ids?.current[walk.current.current(scroller.scrollTop)]);
  }, [scroller, ids, pin, rememberReadingAnchor]);
  const captureMovedAnchor = useCallback(() => {
    if (!anchorPending.current) return;
    if (scroller && walk.current && !stampLive(scroller)) rememberHandScroll();
    else rememberReadingAnchor();
  }, [scroller, rememberReadingAnchor, rememberHandScroll]);
  const wasClamped = useCallback((): boolean => {
    const previous = readingAnchor.current?.scroll;
    if (!keepLanding || !scroller || anchorPending.current || previous === undefined) return false;
    const max = scrollMax(scroller);
    return previous > max && Math.abs(scroller.scrollTop - max) <= 1;
  }, [scroller, keepLanding]);
  // A body can resize after the wheel moved the column but before its scroll event.
  // Read the new position against the layout that still describes the letters on screen.
  const beforeLayout = useCallback(() => {
    const previous = readingAnchor.current?.scroll;
    if (!scroller || previous === undefined || scroller.scrollTop === previous) return;
    // A format switch can restore its paragraph before the scroll event. Let the
    // next layout record that position instead of restoring the old letter offset.
    if (stampLive(scroller)) anchorPending.current = true;
    else if (!wasClamped()) rememberHandScroll();
  }, [scroller, wasClamped, rememberHandScroll]);
  const moved = useCallback(
    (hand: boolean): boolean => {
      if (!scroller) return false;
      if (hand) {
        releaseOpening();
        pin.current = null;
      }
      if (!keepLanding || (!hand && readingAnchor.current?.scroll === scroller.scrollTop)) return false;
      anchorPending.current = true;
      return true;
    },
    [scroller, keepLanding, releaseOpening, pin],
  );
  return {
    layout,
    walk,
    beforeLayout,
    readingAnchor,
    anchorPending,
    rememberReadingAnchor,
    captureMovedAnchor,
    wasClamped,
    moved,
  };
}

interface ReadingAnchor {
  readonly id: string;
  readonly offset: number;
  readonly scroll: number;
  readonly text: { range: Range; offset: number } | null;
  /** The letter before it (after the first), held should its own leave: an own copy gives way to the filed one. */
  readonly beside: { readonly id: string; readonly offset: number } | null;
}

function caretRangeAt(doc: Document, x: number, y: number): Range | null {
  if (doc.caretRangeFromPoint) return doc.caretRangeFromPoint(x, y);
  const position = doc.caretPositionFromPoint?.(x, y);
  if (!position || position.offsetNode.nodeType !== Node.TEXT_NODE) return null;
  const range = doc.createRange();
  range.setStart(position.offsetNode, position.offset);
  range.collapse(true);
  return range;
}

/** The text at the reading line, or the first visible line below a picture; none while a loading frame has no page. */
function frameTextAt(
  letter: HTMLElement,
  scroller: HTMLElement,
  line: number,
  view: number,
): ReadingAnchor["text"] {
  const frame = letter.querySelector<HTMLIFrameElement>("iframe.mb-frame");
  const doc = frame?.contentDocument;
  const root = doc?.documentElement as HTMLElement | null | undefined;
  if (!frame || !doc || !root || (!doc.caretRangeFromPoint && !doc.caretPositionFromPoint)) return null;
  // The frame document has its own viewport. Convert the outer boxes to the CSS pixels
  // used by the scroller and the frame document before finding the caret.
  const bounds = cssRect(frame);
  const offset = bounds.top - cssRect(scroller).top;
  const start = Math.max(0, line - offset);
  const x = Math.min(bounds.width, root.clientWidth) / 2;
  const end = Math.min(bounds.height, view - offset);
  let y = start;
  for (let probes = 0; probes < 12 && y < end; probes++) {
    const range = caretRangeAt(doc, x, y);
    const element = doc.elementFromPoint(x, y);
    if (range?.startContainer.nodeType === Node.TEXT_NODE) {
      const rect = range.getBoundingClientRect();
      // At the top edge of a cell, the caret can already find its text below the cell's padding.
      const inElement = y < rect.top && rect.top < end && element?.contains(range.startContainer);
      if (rect.height > 0 && y <= rect.bottom + 1 && (y >= rect.top - 1 || inElement)) {
        return { range, offset: offset + rect.top };
      }
    }
    const bottom = element?.getBoundingClientRect().bottom;
    // Jump past the element only while the next probe still fits inside the visible interval.
    y = bottom !== undefined && bottom > y && bottom + 1 < end ? bottom + 1 : y + 6;
  }
  return null;
}

export function readingLanding(
  scroller: HTMLElement,
  letters: ReturnType<typeof conversationTops>,
  anchor: ReadingAnchor | null,
  manual: boolean,
) {
  if (!anchor) return;
  const visible = letters.get(anchor.id);
  const beside = !visible && anchor.beside ? letters.get(anchor.beside.id) : undefined;
  if (beside && manual) return { letter: beside.letter, top: beside.top, offset: anchor.beside!.offset };
  if (!visible) return;
  const text = textLanding(scroller, visible.letter, anchor);
  if (text) return { letter: visible.letter, top: text.top, offset: text.offset };
  if (manual) return { letter: visible.letter, top: visible.top, offset: anchor.offset };
}

function textLanding(scroller: HTMLElement, letter: HTMLElement, anchor: ReadingAnchor) {
  const text = anchor.text;
  if (!text) return null;
  const frame = letter.querySelector<HTMLIFrameElement>("iframe.mb-frame");
  const doc = frame?.contentDocument;
  if (!frame || !doc) return null;
  const range = rangeInDocument(text.range, doc);
  if (!range) return null;
  const rect = range.getBoundingClientRect();
  if (rect.height === 0) return null;
  return {
    top: cssRect(frame).top + rect.top - cssRect(scroller).top + scroller.scrollTop,
    offset: text.offset,
  };
}

/** Embedded bytes can replace the frame document while the letter's text stays the same. */
function rangeInDocument(range: Range, doc: Document): Range | null {
  const source = range.startContainer;
  if (source.ownerDocument === doc) return source.isConnected ? range : null;
  const oldBody = source.ownerDocument?.body;
  if (!oldBody?.contains(source) || !doc.body) return null;
  const path: number[] = [];
  for (let node = source; node !== oldBody; node = node.parentNode!) {
    path.push(Array.from(node.parentNode!.childNodes).indexOf(node as ChildNode));
  }
  let node: Node | undefined = doc.body;
  while (node && path.length) node = node.childNodes[path.pop()!];
  if (node?.nodeType !== Node.TEXT_NODE || node.nodeValue !== source.nodeValue) return null;
  const replacement = doc.createRange();
  replacement.setStart(node, range.startOffset);
  replacement.collapse(true);
  return replacement;
}

/**
 * Keep the letter on the reading line, or the one just below it when the line falls between letters. A column at its
 * very top keeps its top, as a browser's own scroll anchoring does: what joins above its first letter is seen there.
 */
function readingAnchorAt(
  letters: ReturnType<typeof conversationTops>,
  line: number,
  view: number,
  scroller: HTMLElement,
  preferred?: string,
): ReadingAnchor | null {
  const scroll = scroller.scrollTop;
  if (scroll <= 0) return null;
  const inView = ({ top, bottom }: { top: number; bottom: number }) =>
    bottom > scroll + line && top < scroll + view;
  const ids = [...letters.keys()];
  const besideOf = (at: number): ReadingAnchor["beside"] => {
    const other = ids[at > 0 ? at - 1 : at + 1];
    const box = other === undefined ? undefined : letters.get(other);
    return box ? { id: other!, offset: box.top - scroll } : null;
  };
  const anchor = (id: string, { top, letter }: { top: number; letter: HTMLElement }): ReadingAnchor => ({
    id,
    offset: top - scroll,
    scroll,
    text: frameTextAt(letter, scroller, line, view),
    beside: besideOf(ids.indexOf(id)),
  });
  if (preferred !== undefined) {
    const letter = letters.get(preferred);
    if (letter && inView(letter)) return anchor(preferred, letter);
  }
  for (const [id, letter] of letters) {
    if (inView(letter)) return anchor(id, letter);
  }
  return null;
}
