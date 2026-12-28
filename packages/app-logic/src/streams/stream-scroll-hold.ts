/**
 * THE ANCHOR HOLD, carried over from the web shell's `StreamShell`: a card that changes height above the reader moves
 * the scroll by the same amount in the same frame. The on-screen card is the anchor; each frame its offset is
 * predicted from the scroll since it was read, and any difference is content that moved on its own, absorbed at once
 * (drift under half a pixel is carried, not dropped). The loop runs inside a window opened by anything that can move
 * the content (a DOM edit, a scroll, a transition, an image's load, a resize, the tab shown) and closed
 * STREAM_HOLD_QUIET_MS after the last; never while the document is hidden. The card the reader opened is its own
 * anchor while it grows.
 */
import { cssRect, type CssRect } from "../geometry/index.js";
import type { StreamScrollCore } from "./stream-scroll-core.js";

/** How long the anchor-hold loop keeps running after the last thing that could move the content. */
export const STREAM_HOLD_QUIET_MS = 1000;

type Opened = { sid: string; until: number; h: number } | null;

export interface StreamAnchor {
  sid: string;
  offset: number;
  scrollTop: number;
  center?: (card: HTMLElement) => number;
}

/** Keep the chosen letter aligned through late layout. A hand scroll or a toggle ends this hold. */
function holdSelection(
  core: StreamScrollCore,
  held: StreamAnchor,
  el: HTMLElement,
  card: HTMLElement,
  offset: number,
): boolean {
  if (!held.center || core.held !== held.sid || core.jump || el.scrollTop !== held.scrollTop) return false;
  const top = held.center(card);
  if (Math.abs(top - el.scrollTop) > 0.5) {
    core.own(() => el.scrollTo({ top, behavior: "instant" }));
  }
  held.offset = offset - (el.scrollTop - held.scrollTop);
  held.scrollTop = el.scrollTop;
  core.holdAcc = 0;
  return true;
}

/**
 * The topmost card that has fully entered the scrollport; a card spanning the whole scrollport is its own anchor
 * before a later card, unless its id is the exclusion. With no card starting in view, the last one still showing: its
 * end and the footer are what the person sees.
 */
function cardInView(
  core: StreamScrollCore,
  el: HTMLElement,
  root: CssRect,
  exclude?: string,
): HTMLElement | null {
  let showing: HTMLElement | null = null;
  for (const c of core.all(el)) {
    /* A close must not anchor the closing card, before either anchor choice. */
    if (exclude !== undefined && core.idOf(c) === exclude) continue;
    const r = cssRect(c);
    /* A mounted card without height is collapsing, not in view: it cannot anchor. */
    if (r.height <= 0) continue;
    // A card below the scrollport is no successor: the visible tail is what the person sees.
    if (r.top >= root.top - 0.5) {
      if (exclude !== undefined && r.top >= root.bottom) return showing;
      return showing && r.top >= root.bottom ? showing : c;
    }
    if (r.bottom > root.bottom) return c;
    if (r.bottom > root.top) showing = c;
  }
  return showing;
}

/** The hold on one scroller; returns what lets it go. */
export function attachHold(core: StreamScrollCore, el: HTMLElement): () => void {
  if (typeof requestAnimationFrame === "undefined") return () => {};
  const doc = el.ownerDocument;
  const view = doc.defaultView;
  const state = { opened: null as Opened, activeUntil: 0 };
  const hidden = (): boolean => doc.hidden;
  const pending = (c: Element | null | undefined): boolean =>
    !!c?.classList.contains(core.inputs.card.pending);

  /** The opened card while it grows and straddles the top, else {@link cardInView}. */
  const pick = (rootRect: CssRect, exclude?: string): HTMLElement | null => {
    const rootTop = rootRect.top;
    const opened = state.opened;
    if (opened) {
      const c = core.one(el, opened.sid);
      const r = c ? cssRect(c) : undefined;
      const live = performance.now() <= opened.until || pending(c);
      if (live && c && r && r.top < rootTop - 0.5 && r.bottom > rootTop) return c;
    }
    return cardInView(core, el, rootRect, exclude);
  };
  const remember = (rootRect: CssRect, exclude?: string): void => {
    const c = pick(rootRect, exclude);
    const r = c ? cssRect(c) : null;
    core.holdAt =
      c && r ? { sid: core.idOf(c), offset: r.top - rootRect.top, scrollTop: el.scrollTop } : null;
  };

  const frame = (): void => {
    if (hidden() || performance.now() > state.activeUntil) {
      core.holdRaf = 0;
      return;
    }
    core.holdRaf = requestAnimationFrame(frame);
    const rootRect = cssRect(el);
    if (rootRect.height <= 0) return; // detached, or a hidden tab: nothing to hold
    const held = core.holdAt;
    const card = held ? core.one(el, held.sid) : null;
    const box = card ? cssRect(card) : null;
    /* No anchor yet, or it left the pile, unmounted or collapsed under the sliding window: take a new one. */
    if (core.inputs.seam?.edgeLanding?.() || !held || !card || !box || box.height <= 0) {
      core.holdAcc = 0;
      remember(rootRect);
      return;
    }
    const offset = box.top - rootRect.top;
    if (holdSelection(core, held, el, card, offset)) return;
    const drift = offset - (held.offset - (el.scrollTop - held.scrollTop));
    // A landing in flight re-measures its own card: drift it saw is not spent after it.
    core.holdAcc = core.jump ? 0 : core.holdAcc + drift;
    if (Math.abs(core.holdAcc) > 0.5) {
      const by = core.holdAcc;
      core.holdAt = { ...held, offset: held.offset + drift };
      core.holdAcc = 0;
      core.own(() => el.scrollTo({ top: el.scrollTop + by, behavior: "instant" }));
    }
    followOpened();
    /* Re-anchor every frame, from the state after any correction. */
    remember(rootRect);
  };
  const followOpened = (): void => {
    const opened = state.opened;
    if (!opened) return;
    const oc = core.one(el, opened.sid);
    const oh = oc ? cssRect(oc).height : -1;
    if (Math.abs(oh - opened.h) > 0.5)
      state.opened = { ...opened, h: oh, until: performance.now() + STREAM_HOLD_QUIET_MS };
    else if (performance.now() > opened.until && !pending(oc)) state.opened = null;
  };

  const arm = (): void => {
    if (hidden()) return;
    state.activeUntil = performance.now() + STREAM_HOLD_QUIET_MS;
    if (!core.holdRaf) core.holdRaf = requestAnimationFrame(frame);
  };
  const observer = typeof MutationObserver === "function" ? new MutationObserver(arm) : null;
  observer?.observe(el, { subtree: true, childList: true, attributes: true, characterData: true });
  const onEl = ["scroll", "transitionrun", "transitionend", "animationend"] as const;
  for (const kind of onEl) el.addEventListener(kind, arm, kind === "scroll" ? { passive: true } : undefined);
  el.addEventListener("load", arm, true);
  view?.addEventListener("resize", arm);
  doc.addEventListener("visibilitychange", arm);
  arm(); // mounting is a change: the first cards are arriving as this runs.
  /* The press, before its commit: the anchor is taken now, from the geometry the change moves away from. */
  core.toggledFn = (sid, open) => {
    const rootRect = cssRect(el);
    if (rootRect.height <= 0) return;
    if (open) {
      const c = core.one(el, sid);
      state.opened = { sid, until: performance.now() + STREAM_HOLD_QUIET_MS, h: c ? cssRect(c).height : -1 };
    } else if (state.opened?.sid === sid) {
      state.opened = null;
    }
    core.holdAcc = 0;
    /* A close re-anchors below the closing card: the spanning pick must not hold that card. */
    remember(rootRect, open ? undefined : sid);
    arm();
  };

  return () => {
    if (core.holdRaf) cancelAnimationFrame(core.holdRaf);
    core.holdRaf = 0;
    state.activeUntil = 0;
    observer?.disconnect();
    for (const kind of onEl) el.removeEventListener(kind, arm);
    el.removeEventListener("load", arm, true);
    view?.removeEventListener("resize", arm);
    doc.removeEventListener("visibilitychange", arm);
    core.toggledFn = () => {};
    state.opened = null;
    core.holdAt = null;
    core.holdAcc = 0;
  };
}
