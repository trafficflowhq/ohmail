"use client";

/**
 * THE PLACE READ in a column: the letter and its text at the reading line, taken down at a hand scroll and put back on
 * its line whenever the layout around it changes, also when the column turns or gets another width.
 */
import { useCallback, useRef } from "react";
import type { Walk } from "@ohmail/client-engine";
import { cssRect } from "../geometry/index.js";
import { THREAD_DOM, type ThreadDomNames } from "../reading/reader-seen.js";
import { stampLive } from "../session/programmatic-scroll.js";
import { textAt, textLanding, type ReadingText } from "./reading-text.js";
import { LANDING_ROOM, measureLanding, openingClearance, scrollMax, threadLayout } from "./thread-landing.js";

type Letters = ReturnType<typeof threadLayout>["at"];

export function useThreadPosition(
  scroller: HTMLElement | null,
  keepLanding: boolean,
  releaseOpening: () => void,
  pin: { current: string | null },
  ids?: { current: readonly string[] },
  names?: ThreadDomNames,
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
      // The heading gives up height while the column scrolls, and nothing is measured then.
      const under = names?.head ? openingClearance(scroller, names, cssRect(scroller).top) : line;
      const next = readingAnchorAt(at, line, view, scroller, preferred, under);
      const scroll = scroller.scrollTop;
      const width = scroller.clientWidth;
      // A letter just held keeps its place: re-read off a scroll WebKit rounded, it would creep at every change above.
      // Once the column turned it is the place read before the turn, wherever that stands at this width. A letter whose
      // body has come in or was drawn anew since is read anew, with the text it has: a place is one reading, never two
      // put together.
      const from = held ? turnedFrom(held, width) : null;
      const anew = held?.lost === true && Boolean(next?.text);
      const keeps = held && !anew && (from !== null || (next?.id === held.id && (held.text || !next.text)));
      readingAnchor.current = keeps
        ? { ...held, scroll, width, from, beside: besideOf(at, held.id, scroll) }
        : next;
    },
    [scroller, keepLanding, names],
  );
  /* While the column's end is held for a reply: what is read is taken down, what was read before a turn stays that. */
  const rememberUnheld = useCallback(() => {
    const before = anchorPending.current ? null : readingAnchor.current;
    const turned = before && scroller && turnedFrom(before, scroller.clientWidth) !== null;
    rememberReadingAnchor(undefined, turned ? before : null);
  }, [scroller, rememberReadingAnchor]);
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
    const held = readingAnchor.current;
    if (!keepLanding || !scroller || anchorPending.current || !held) return false;
    // A scroll the app just made is no cut, but for a column that turned: its letters' frames get shorter after it.
    if (stampLive(scroller) && held.from === null) return false;
    const max = scrollMax(scroller);
    if (held.scroll > max && Math.abs(scroller.scrollTop - max) <= 1) return true;
    // A column that turns can be shorter for a moment than it ends up: the scroll was cut there, not by a hand.
    return scroller.scrollTop < held.scroll && scroller.clientWidth !== held.width;
  }, [scroller, keepLanding]);
  // A body can resize after the wheel moved the column but before its scroll event.
  // Read the new position against the layout that still describes the letters on screen.
  const beforeLayout = useCallback(() => {
    const previous = readingAnchor.current?.scroll;
    if (!scroller || previous === undefined || scroller.scrollTop === previous || wasClamped()) return;
    // A format switch can restore its paragraph before the scroll event. Let the
    // next layout record that position instead of restoring the old letter offset.
    if (stampLive(scroller)) anchorPending.current = true;
    else rememberHandScroll();
  }, [scroller, wasClamped, rememberHandScroll]);
  const moved = useCallback(
    (hand: boolean): boolean => {
      if (!scroller) return false;
      if (hand) {
        releaseOpening();
        pin.current = null;
      }
      // Where the column was last measured nobody has moved it: the browser cut the scroll itself, and tells it late.
      const still = readingAnchor.current?.scroll === scroller.scrollTop;
      if (!keepLanding || (still && !hand)) return false;
      if (!still) anchorPending.current = true;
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
    rememberUnheld,
    captureMovedAnchor,
    wasClamped,
    moved,
  };
}

interface ReadingAnchor {
  readonly id: string;
  readonly offset: number;
  readonly scroll: number;
  readonly text: ReadingText | null;
  /** How wide the column was when it was last measured: one that turned is laid out anew. */
  readonly width: number;
  /** How wide the column was when this was read, once it has turned since. */
  readonly from: number | null;
  /** The reading line when it was read, under a heading that stays over the text on wide windows only. */
  readonly line: number;
  /** Where its letter's top stood when the text was last found, in which column: the hold once that text is gone. */
  readonly stood: { readonly width: number; readonly offset: number; readonly letters: number };
  /** Its text was not in the letter at the last measure: hidden, drawn anew, or in a frame that is loading. */
  readonly lost: boolean;
  /** The letter before it (after the first), held should its own leave: an own copy gives way to the filed one. */
  readonly beside: { readonly id: string; readonly offset: number } | null;
}

/** The width at which `anchor` was read, if the column has had another one since or has it now. */
const turnedFrom = (anchor: ReadingAnchor, width: number): number | null =>
  anchor.from ?? (width === anchor.width ? null : anchor.width);

/**
 * Puts what was read back on its line. A wide window's heading gives up height while the column scrolls, so the line is
 * read again at the place it landed, until both agree. Null when nothing of it is left in the column.
 */
export function landReading(
  scroller: HTMLElement,
  measured: ReturnType<typeof threadLayout>,
  anchor: ReadingAnchor,
  options: {
    readonly bodyChanged: boolean;
    readonly names?: ThreadDomNames;
    readonly layoutNow: () => ReturnType<typeof threadLayout>;
  },
) {
  return drawnStraight(scroller, measured.at.get(anchor.id)?.letter, (tilted) => {
    let geometry = tilted ? options.layoutNow() : measured;
    for (let pass = 1; ; pass += 1) {
      const { line } = geometry;
      const target = readingLanding(scroller, geometry, anchor);
      if (!target) return null;
      const { max } = measureLanding(scroller, target, target.offset, {
        keepLanding: true,
        newestFirst: false,
        bodyChanged: options.bodyChanged,
        line,
      });
      const lineNow = openingClearance(scroller, options.names ?? THREAD_DOM, cssRect(scroller).top);
      if (pass === 3 || Math.abs(lineNow - line) <= 0.5)
        return { geometry, reading: target.reading, max, top: null };
      geometry = options.layoutNow();
    }
  });
}

/**
 * Measures with the sheet of `letter` drawn as it will lie. A turn, or a reply that opens, can put the letter under the
 * foot for a moment, where sheets come up tilted; the browser draws it straight one frame after it landed.
 */
function drawnStraight<T>(
  scroller: HTMLElement,
  letter: HTMLElement | undefined,
  measure: (tilted: boolean) => T,
): T {
  const sheet = tiltedSheet(scroller, letter);
  if (!sheet) return measure(false);
  sheet.style.animationName = "none";
  try {
    return measure(true);
  } finally {
    sheet.style.removeProperty("animation-name");
  }
}

function tiltedSheet(scroller: HTMLElement, letter: HTMLElement | undefined): HTMLElement | null {
  const win = scroller.ownerDocument.defaultView;
  // Chromium says the identity of a sheet that has come up.
  const straight = ["", "none", "matrix(1, 0, 0, 1, 0, 0)"];
  for (let el = letter ?? null; win && el && el !== scroller; el = el.parentElement)
    if (!straight.includes(win.getComputedStyle(el).transform)) return el;
  return null;
}

/**
 * Where what was read goes, and what is held from then on: null when it is read anew there. Since a turn, the heading's
 * height and the column's end are asked at every measure: a letter's frame gets its new height after its text.
 */
export function readingLanding(
  scroller: HTMLElement,
  { at, line, view }: ReturnType<typeof threadLayout>,
  anchor: ReadingAnchor,
) {
  const { beside } = anchor;
  const width = scroller.clientWidth;
  const from = turnedFrom(anchor, width);
  // A turn draws the heading at another height: what was read keeps its place under it. Else, and turned back, it
  // stands where it was seen.
  const by = from === null || from === width ? 0 : line - anchor.line;
  const visible = at.get(anchor.id);
  const other = !visible && beside ? at.get(beside.id) : undefined;
  if (other)
    return {
      letter: other.letter,
      top: other.top,
      offset: beside!.offset + (anchor.from === null ? by : 0),
      reading: null,
    };
  if (!visible) return;
  const { letter } = visible;
  const text = anchor.text && textLanding(scroller, letter, anchor.text);
  const lost = anchor.text !== null && !text;
  const top = text ? text.top : visible.top;
  const inLetter = top - visible.top;
  // A letter that joins after a turn makes room at the column's end: what is read stays where it is seen all the same.
  const joined = from !== null && anchor.stood.letters !== at.size;
  const stood = (lost || joined) && anchor.stood.width === width ? anchor.stood : null;
  const offset = stood ? stood.offset + inLetter : (text ? text.offset : anchor.offset) + by;
  const room = Number.parseFloat(scroller.style.getPropertyValue(LANDING_ROOM)) || 0;
  const atEnd = top - Math.max(0, scrollMax(scroller) - room);
  const height = visible.bottom - visible.top;
  let give = 0;
  // Its text is gone, hidden or replaced, and the rest of the letter would stand above the column.
  if (!text && offset + height <= line) give = Math.max(atEnd, Math.min(line, view - height)) - offset;
  else if (from !== null || at.size === 1) give = Math.max(0, atEnd - offset);
  const held = offset + give;
  return {
    letter,
    top,
    offset: held,
    // At the same width it had to give way for good, and is read where it is seen now.
    reading:
      (from === null && give > 0) || (stood && joined)
        ? null
        : { ...anchor, lost, stood: stood ?? { width, offset: held - inLetter, letters: at.size } },
  };
}

/** The letter before this one, or after the first. */
function besideOf(letters: Letters, id: string, scroll: number): ReadingAnchor["beside"] {
  const ids = [...letters.keys()];
  const at = ids.indexOf(id);
  const other = ids[at > 0 ? at - 1 : at + 1];
  const box = other === undefined ? undefined : letters.get(other);
  return box ? { id: other!, offset: box.top - scroll } : null;
}

/**
 * Keep the letter on the reading line, or the one just below it when the line falls between letters. A column at its
 * very top keeps its top, as a browser's own scroll anchoring does: what joins above its first letter is seen there.
 */
function readingAnchorAt(
  letters: Letters,
  line: number,
  view: number,
  scroller: HTMLElement,
  preferred?: string,
  under = line,
): ReadingAnchor | null {
  const scroll = scroller.scrollTop;
  if (scroll <= 0) return null;
  const inView = ({ top, bottom }: { top: number; bottom: number }) =>
    bottom > scroll + line && top < scroll + view;
  const anchor = (id: string, { top, letter }: { top: number; letter: HTMLElement }): ReadingAnchor =>
    drawnStraight(scroller, letter, (tilted) => {
      const offset = tilted ? cssRect(letter).top - cssRect(scroller).top : top - scroll;
      const width = scroller.clientWidth;
      return {
        id,
        offset,
        scroll,
        text: textAt(letter, scroller, line, view),
        width,
        from: null,
        line: under,
        stood: { width, offset, letters: letters.size },
        lost: false,
        beside: besideOf(letters, id, scroll),
      };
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
