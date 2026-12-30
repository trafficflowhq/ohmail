/**
 * ONE FINGER ON ONE ROW, tracked: where it came down, whether it has claimed the row, how far it went. Pure, so the
 * list's layer is wiring and the cases are data. The claim is judged in the window's px (the phone's rule was
 * written in points); the travel and the fire in the page's, which is what the row is drawn in.
 */
import { swipeClaims, SWIPE_FIRE_DX } from "./row-swipe.js";

export interface SwipeTrack {
  /** Where the finger came down, in the window's px. */
  readonly x: number;
  readonly y: number;
  /** The row is the finger's: from here on the list does not scroll under it. */
  readonly claimed: boolean;
  /** How far the finger has gone across since it came down, in the page's px. */
  readonly dx: number;
}

/** Which sides of the row carry a verb. A side without one is not drawn and fires nothing. */
export interface SwipeSides {
  readonly tray?: boolean;
  readonly right: boolean;
  readonly left: boolean;
}

export const SWIPE_TRAY_DX = 168;

const BOTH: SwipeSides = { right: true, left: true };

export function swipeStart(x: number, y: number): SwipeTrack {
  return { x, y, claimed: false, dx: 0 };
}

/**
 * The finger moved to (x, y) in the window, `travel` across in the page. The claim is asked at every move until it
 * holds, as on the phone: there is no giving up, so a scroll that turns into a clean swipe is still a swipe.
 */
export function swipeMove(track: SwipeTrack, x: number, y: number, travel: number): SwipeTrack {
  const claimed = track.claimed || swipeClaims(x - track.x, y - track.y);
  return { ...track, claimed, dx: claimed ? travel : 0 };
}

const sideOf = (dx: number): "left" | "right" => (dx > 0 ? "right" : "left");

/** How far the row is drawn now, in the page's px: the finger's own travel — the row eases it once itself — and
 *  0 until claimed, and 0 toward a side with no verb. */
export function swipeDrawn(track: SwipeTrack, has: SwipeSides = BOTH): number {
  if (!track.claimed || track.dx === 0 || !has[sideOf(track.dx)]) return 0;
  return track.dx;
}

/** The finger let go (or the system took it): the verb it presses, or null. A cancel presses nothing. */
export function swipeEnd(
  track: SwipeTrack,
  cancelled: boolean,
  has: SwipeSides = BOTH,
): keyof SwipeSides | null {
  if (cancelled || !track.claimed || Math.abs(track.dx) < SWIPE_FIRE_DX) return null;
  if (has.right && has.tray && track.dx >= SWIPE_TRAY_DX) return "tray";
  const side = sideOf(track.dx);
  return has[side] ? side : null;
}
