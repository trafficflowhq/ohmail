/**
 * Land an active card while its neighbours measure in. The spy stands down during the move, and a far landing
 * starts a new leave range at the destination.
 */
import { stampLive } from "../session/programmatic-scroll.js";
import { cssRect } from "../geometry/index.js";
import { ANCHOR_TOLERANCE_PX, type StreamScrollCore } from "./stream-scroll-core.js";

/** Where a landed card sits: 14px below the top of the scrollport. */
const LANDING_LEAD_PX = 14;

export type StreamAlignment = "start" | "center";

function streamLandingOf(el: HTMLElement, card: HTMLElement, align: StreamAlignment) {
  const box = cssRect(card);
  const offset = box.top - cssRect(el).top;
  const view = el.clientHeight;
  // Centre a short card. For a long letter keep the header in view as its body arrives.
  const focus = box.height > view / 2 ? view / 3 : (view - box.height) / 2;
  let lead = align === "center" ? focus : LANDING_LEAD_PX;
  if (align === "center" && card.parentElement?.hasAttribute("data-folded")) {
    // The column already reserves the action bar's space in its bottom padding.
    const foot = Number.parseFloat(getComputedStyle(el).paddingBottom) || 0;
    const room = view - box.height - foot;
    // It fits when the space left above it after the foot is nonnegative, even if that is less than the lead.
    if (room >= 0) lead = Math.min(lead, room);
  }
  const raw = el.scrollTop + offset - lead;
  const top = Math.min(Math.max(raw, 0), Math.max(0, el.scrollHeight - view));
  return { offset, height: box.height, raw, top };
}
/** Frames a landing may correct for before it is reported anyway. */
const ANCHOR_FRAMES = 90;
/** Frames the landing must hold before it is reported. */
const ANCHOR_STABLE_FRAMES = 3;

export function landOn(
  core: StreamScrollCore,
  id: string,
  onLanded?: () => void,
  align: StreamAlignment = "start",
): void {
  const el = core.el;
  if (!el) return;
  const find = (): HTMLElement | null => core.one(el, id);
  const card = find();
  // A card that is not mounted cannot be scrolled to, and `onLanded` is not called: nothing landed.
  if (!card) return;
  // The app's move, not the reader's scroll.
  core.moved();
  core.pin(id);
  core.owed = false; // the jump sets the cursor
  // One landing at a time.
  if (core.anchor) cancelAnimationFrame(core.anchor);
  core.anchor = 0;
  const { offset, top: flying } = streamLandingOf(el, card, align);
  const topFor = (target: HTMLElement): number => streamLandingOf(el, target, align).top;
  // Protect the landing from the scroll-spy for the flight's duration; re-stamped on every correction.
  const protect = (): void => core.protectJump(id, topFor);
  protect();
  /** Is the card already laid out near the fold: measured on the card, never on an offset. */
  const near = offset > -el.clientHeight && offset < el.clientHeight * 2;
  const reduced =
    el.closest('[data-rm="1"]') !== null ||
    el.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  const smooth = !reduced && (near || (align === "center" && el.clientHeight > 0));
  // A far jump ends the tracked run; the next one starts where the landing rests.
  if (!near) {
    core.landing = true;
    core.range = { newestSeenId: null, bottomVisibleId: null };
    core.shown = null;
  } else if (core.landing) {
    // A near jump cut a far landing short: the run starts here.
    core.landing = false;
    core.restart();
    core.measure();
  }
  if (smooth) {
    if (!near) {
      // Start the approach inside the destination window, past the skipped virtual rows.
      const distance = el.scrollTop - flying;
      const approach = Math.min(el.clientHeight / 2, Math.abs(distance));
      const top = flying + Math.sign(distance) * approach;
      core.own(() => el.scrollTo({ top, behavior: "instant" }));
    }
    el.scrollTo({ top: flying, behavior: "smooth" });
  } else core.own(() => el.scrollTo({ top: flying, behavior: "instant" }));
  // Expand a near card now so the landing can account for the change in its height.
  if (near) onLanded?.();
  const settle = settler(core, el, { id, near, smooth, align, flying, find, protect, onLanded });
  core.anchor = requestAnimationFrame(settle);
  core.positionChanged();
}

interface Flight {
  readonly id: string;
  readonly near: boolean;
  readonly smooth: boolean;
  readonly align: StreamAlignment;
  flying: number;
  readonly find: () => HTMLElement | null;
  readonly protect: () => void;
  readonly onLanded?: () => void;
}

/** One frame of the landing, again each frame until it holds at the line, or parks at the reachable end on screen. */
function settler(core: StreamScrollCore, el: HTMLElement, f: Flight): () => void {
  const { id, near, smooth, align, find } = f;
  let frames = 0;
  let held = 0;
  const hands = core.hands();
  let last = el.scrollTop;
  let gap = Math.abs(f.flying - last);
  let still = 0;
  const rest = (): void => {
    core.landing = false;
    core.restart();
    core.measure();
  };
  /** The landing is over: the spy and the hold loop take the card from here. */
  const flown = (): void => {
    if (core.jump?.id === id) {
      core.jump = null;
      core.spy();
    }
    core.positionChanged();
  };
  const cancel = (): void => {
    if (!near) rest();
    flown();
  };
  const done = (offset: number): void => {
    if (!near) {
      rest();
      f.onLanded?.();
    }
    // Keep the destination itself as the anchor when nearby previews finish loading.
    if (align === "center") {
      core.holdAt = {
        sid: id,
        scrollTop: el.scrollTop,
        offset,
        center: (card) => streamLandingOf(el, card, align).top,
      };
    }
    core.inputs.seam?.settled?.();
    flown();
  };
  const settle = (): void => {
    core.anchor = 0;
    const c = find();
    if (!c || core.hands() !== hands || (core.held !== id && (core.held !== null || near || smooth)))
      return cancel();
    const { offset, height, raw, top: aim } = streamLandingOf(el, c, align);
    const atLine = Math.abs(raw - el.scrollTop) <= ANCHOR_TOLERANCE_PX;
    const onScreen = offset < el.clientHeight - 1 && offset + height > 1;
    // An expanded conversation has already put its latest reply on the reading line.
    // Moving the whole card again would hide that reply behind the earlier letters.
    if (near && f.onLanded && onScreen && el.scrollTop !== last && stampLive(el)) {
      core.toggledFn(id, true);
      return done(offset);
    }
    const parked = Math.abs(aim - el.scrollTop) <= ANCHOR_TOLERANCE_PX && onScreen;
    if (atLine || parked) {
      if (++held >= ANCHOR_STABLE_FRAMES) return done(offset);
    } else if (smooth) {
      held = 0;
      // Moved away from the flight's end: somebody else scrolled (a scrollbar), and it is theirs.
      if (
        (near || Math.abs(aim - f.flying) <= ANCHOR_TOLERANCE_PX) &&
        Math.abs(f.flying - el.scrollTop) > gap + ANCHOR_TOLERANCE_PX
      )
        return cancel();
      still = el.scrollTop === last ? still + 1 : 0;
      // The card moved under the flight: fly on to where it is now; at rest, put it there.
      if (Math.abs(aim - f.flying) > ANCHOR_TOLERANCE_PX) {
        f.flying = aim;
        still = 0;
        el.scrollTo({ top: aim, behavior: "smooth" });
      } else if (still >= (align === "center" ? 6 : 2)) {
        core.own(() => el.scrollTo({ top: aim, behavior: "instant" }));
      }
    } else {
      held = 0;
      core.own(() => el.scrollTo({ top: aim, behavior: "instant" }));
    }
    last = el.scrollTop;
    gap = Math.abs(f.flying - last);
    if (++frames > ANCHOR_FRAMES) return done(offset);
    f.protect();
    core.anchor = requestAnimationFrame(settle);
  };
  return settle;
}
