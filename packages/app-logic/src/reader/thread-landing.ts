import { cssRect } from "../geometry/index.js";
import { THREAD_DOM, letterBodyIsReady, viewOf, type ThreadDomNames } from "../reading/reader-seen.js";
import { scrollProgrammatically } from "../session/programmatic-scroll.js";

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

export function scrollMax(scroller: HTMLElement): number {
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
    const top = position(rect.top);
    // Under the foot a sheet is drawn tilted, and a long one looks far shorter than it lies: the layout's height counts.
    const bottom = Math.max(position(rect.bottom), top + letter.offsetHeight);
    at.set(letter.dataset.convId ?? "", { top, bottom, letter });
  }
  return at;
}
