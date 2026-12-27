/**
 * The keys with which the browser itself scrolls a focused scroller.
 *
 * Deliberately NOT the app's navigation letters. `j`/`k` in Reads and
 * Receipts move the cursor and then call `scrollTo` on the stream, so
 * treating a keypress as scroll intent would let a j-sweep mark every card
 * it flew past — the same defect through a different door.
 */
export const SCROLL_KEYS: ReadonlySet<string> = new Set([
  "PageDown",
  "PageUp",
  "Home",
  "End",
  "ArrowDown",
  "ArrowUp",
  " ",
  "Spacebar",
]);

/**
 * A vertical wheel with no modifier and uncanceled is a scroll the person's own hand made: a Ctrl wheel is the
 * browser's zoom, a Shift wheel a sideways scroll, and an Alt, Meta, or canceled wheel a gesture another control
 * took, none a reading hand. A plain trackpad diagonal still counts.
 */
export const verticalReadingWheel = (e: WheelEvent): boolean =>
  !e.defaultPrevented && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.deltaY !== 0;
