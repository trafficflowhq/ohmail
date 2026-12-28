"use client";

import type { EngineMessage } from "@ohmail/wire";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  EVIDENCE_WINDOW_MS, THREAD_TOP_LINES, createThreadRead,
  type LineBox, type ThreadPanel, type ThreadRead, type ThreadView,
} from "@ohmail/client-engine";
import { cssRect } from "../geometry/index.js";
import { SCROLL_KEYS } from "../keys/index.js";
import { verticalReadingWheel } from "../keys/scroll-keys.js";
import { useStableCallback } from "../press/stable-callback.js";
import { pageModal } from "../session/modal-gate.js";
import { releasesReaderPosition, stampLive } from "../session/programmatic-scroll.js";
import type { ThreadWalkChannel } from "./thread-walk-channel.js";

/**
 * THE THREAD-READ RULE IN THE READER — the DOM adapter over the engine's `createThreadRead`. Each
 * panel is a `[data-conv-id]` element: its sender line is `.msg-from`, its first lines the top of its
 * body block (`.msg-body`, `.pm-body`; a framed body's frame) down about `THREAD_TOP_LINES` lines of
 * the body's own line height, or to the body's end where it is shorter, and the end of its text is that
 * end (a framed body's frame foot, else `[data-own-end]`, else the block's foot); it is ready while it
 * carries `data-body-ready`, unread while it carries `data-unseen`. The view is the scroller's box above
 * the sticky bar or the reply dock. One observe per frame, on scroll, resize, a panel's size or
 * attributes changing, the window coming back, and when a dwell under way is due. The rule (the
 * engine's header): "A message turns read once its first lines have stayed on screen for 0.7 s and its
 * sender line has been fully on screen or the end of its text has been on screen (a preview counts), in
 * either order. Nothing that was never on screen turns read; Mark unread starts it over."
 *
 * A look counts only while the person can be reading: the tab visible, and the window focused or
 * scrolled by the person's own hand within the evidence window (a wheel over a window beside another
 * app). Any other look starts every dwell over. A look whose layout moved since the previous one
 * counts nothing and looks again: between a body landing and the thread anchor's correction the view
 * is one no one saw. A framed body is ready only once its frame was measured (its end marker drawn),
 * and a body that still stands in for its frame (`data-body-pending`) is not ready.
 *
 * The evidence code only ENTERS a preview: a press or touch on a message's own panel or on the
 * scroller's box (never on a verb, a menu or a field: `pressEnters`), a wheel, and a scroll the person made (a free scroll key, or the frame clause: pointer on a framed body, the
 * document focused, no key, focus or selection move just before). A stamped app scroll, one while
 * the geometry moved, or one within a second of a resize never enters. A landing given `restMs` is
 * also entered once the cursor rests on it ({@link LANDING_REST_MS}).
 */

export { EVIDENCE_WINDOW_MS };

/**
 * A LANDING THE PERSON RESTS ON IS ENTERED: the Ohbox's j/k, a verb's advance or an Undo, or ↓/↑
 * (j/k in History) in a reader off the Ohbox, put the cursor here, and it stayed this long with the
 * window in front, no page modal over it and no command since. With the 0.7 s dwell, a message on
 * screen reads 2 s after the cursor stopped.
 */
export const LANDING_REST_MS = 1300;

/**
 * The rule's clock and its dwell timer. Production reads the monotonic clock, which a change of the
 * system clock (a jump forward or back) cannot move; a test that lays the reader out passes the dwell
 * by hand (`test/fixtures/thread-layout.ts`) rather than waiting it out.
 */
export const threadReadTime = {
  now: (): number => performance.now(),
  after: (ms: number, run: () => void): (() => void) => {
    const t = setTimeout(run, ms);
    return () => clearTimeout(t);
  },
};

/**
 * WHERE THE RULE READS A COLUMN: each panel's sender line and text block, and the controls that end the view (and
 * that a press on is no reading). `stopsRoot`: the stops are looked for from the scroller's closest such element,
 * for a column whose action panel floats beside its scroller. Absent, today's reader's classes.
 */
export interface ThreadDomNames {
  readonly from: string;
  readonly body: string;
  readonly stops: string;
  readonly stopsRoot?: string;
  /** What stays over the scroller's top while it scrolls (a column's head), where a column has one. */
  readonly head?: string;
}

/** Today's reader's classes. */
export const THREAD_DOM: ThreadDomNames = { from: ".msg-from", body: ".msg-body, .pm-body", stops: ".msg-actions, .reply-dock" };

export interface ThreadReadDomOptions {
  scroller: HTMLElement;
  /** Where the panels' parts and the view's stops are; absent, {@link THREAD_DOM}. */
  names?: ThreadDomNames;
  record: ThreadRead;
  /** Ids that turned read in one look — one write per look. */
  onRead: (ids: string[]) => void;
  /** The person showed they are reading here: the visit is entered. */
  onEnter: () => void;
  /** Every hand scroll — the thread anchor's handover rides the same authority. */
  onHumanScroll?: () => void;
  /** Is a framed body under the pointer? Injected in tests (jsdom has no `:hover`). */
  frameHovered?: () => boolean;
  documentFocused?: () => boolean;
  visible?: () => boolean;
  now?: () => number;
  /** The frame scheduler; tests run it by hand. */
  frame?: (run: () => void) => () => void;
  /** The dwell's timer: run once `ms` from now. */
  after?: (ms: number, run: () => void) => () => void;
  /** A landing: an unentered visit is entered after this long attended, unless a command came first. */
  restMs?: number;
  /** What the rest calls (default `onEnter`). */
  onRest?: () => void;
  /** The cursor stayed `restMs` on this landing, whatever came in between (its pictures may load). */
  onStay?: () => void;
  /** Does the landing show a message held unread for the visit ({@link UnreadHold})? Its rest never enters it. */
  held?: () => boolean;
}

export interface ThreadReadDom {
  readonly scroller: HTMLElement;
  /** Look again in the next frame (the record was entered, a body landed). */
  poke: () => void;
  dispose: () => void;
}

/** Is a framed mail body under the pointer — the one sign of the person a wheel over it leaves us. */
export function frameEngaged(scroller: HTMLElement): boolean {
  try {
    return scroller.querySelector("iframe.mb-frame:hover") !== null;
  } catch {
    return false; // an engine without `:hover` in selectors answers no
  }
}

/**
 * The next frame, or a short timer where no frame comes (a tab the browser throttles, a test on
 * fake timers): whichever is first runs, once.
 */
export function nextFrame(win: Window, run: () => void): () => void {
  let done = false;
  const go = (): void => {
    if (done) return;
    done = true;
    run();
  };
  const raf = win.requestAnimationFrame ? win.requestAnimationFrame(go) : null;
  const timer = win.setTimeout(go, 16);
  return () => {
    done = true;
    if (raf !== null) win.cancelAnimationFrame?.(raf);
    win.clearTimeout(timer);
  };
}

const box = (el: Element | null): LineBox | null => {
  if (!el) return null;
  const r = cssRect(el);
  return { top: r.top, bottom: r.bottom };
};

/** A line where the body says nothing usable about its own (jsdom, an engine answering `normal` without a size). */
export const TOP_LINE_FALLBACK_PX = 24;

/** One line of this body's text, in CSS px: its resolved line height, `normal` taken as 1.2 of the font. */
export function lineHeightOf(el: Element): number {
  const cs = el.ownerDocument.defaultView?.getComputedStyle(el);
  const raw = cs?.lineHeight ?? "";
  const size = Number.parseFloat(cs?.fontSize ?? "");
  const n = Number.parseFloat(raw);
  if (raw.endsWith("px") && n > 0) return n;
  if (Number.isFinite(n) && n > 0 && /^[\d.]+$/.test(raw.trim()) && size > 0) return n * size;
  if (raw === "normal" && size > 0) return 1.2 * size;
  return TOP_LINE_FALLBACK_PX;
}

/** The panels inside a scroller, in document order, as the rule reads them. */
export function panelsOf(scroller: HTMLElement, names: ThreadDomNames = THREAD_DOM): ThreadPanel[] {
  return [...scroller.querySelectorAll<HTMLElement>("[data-conv-id]")].map((el) => {
    const from = el.querySelector(names.from);
    const first = from && cssRect(from).height > 0 ? box(from) : null;
    const mark = el.querySelector("[data-own-end]");
    const frame = el.querySelector("iframe.mb-frame");
    const block = el.querySelector(names.body);
    let lead: LineBox | null = null;
    let end: LineBox | null = null;
    if (block) {
      // THE FIRST LINES: from the body's top (a framed body's, the frame's) about three lines down, or
      // to its end where it is shorter — the whole of a short body is its top.
      const b = cssRect(block);
      const f = frame ? cssRect(frame) : null;
      const top = f ? f.top : b.top;
      const foot = f ? f.bottom : mark ? cssRect(mark).top : b.bottom;
      const lines = THREAD_TOP_LINES * lineHeightOf(block);
      lead = { top, bottom: Math.max(top, Math.min(top + lines, foot)) };
      const at = Math.max(top, foot);
      end = { top: at, bottom: at };
    }
    return {
      id: el.dataset.convId!,
      ready: letterBodyIsReady(el, frame, mark),
      height: cssRect(el).height,
      first,
      lead,
      end,
    };
  });
}

/** The renderer adds its end marker after measuring the frame. */
export function letterBodyIsReady(
  letter: HTMLElement,
  frame = letter.querySelector("iframe.mb-frame"),
  end = letter.querySelector("[data-own-end]"),
): boolean {
  return letter.hasAttribute("data-body-ready") &&
    (frame === null || end !== null) &&
    letter.querySelector("[data-body-pending]") === null;
}

/** Cache the reading geometry in scroll coordinates. A scroll changes the view, not the panels. */
function panelGeometry(scroller: HTMLElement, names: ThreadDomNames) {
  const offset = () => scroller.scrollTop - cssRect(scroller).top;
  const shapeOf = (heights: number[]): string =>
    [scroller.scrollHeight, scroller.clientHeight, scroller.clientWidth, ...heights].join(",");
  const read = () => {
    const panels = panelsOf(scroller, names);
    return { panels, shape: shapeOf(panels.map((p) => p.height)), at: offset(), unread: unreadIn(scroller) };
  };
  /* No observers to announce a change of layout: every look has to read again. */
  const blind = typeof ResizeObserver === "undefined" || typeof MutationObserver === "undefined";
  let cached: ReturnType<typeof read> | undefined;
  let dirty = false;
  return {
    initial: shapeOf(Array.from(scroller.querySelectorAll("[data-conv-id]"), (el) => cssRect(el).height)),
    invalidate: () => { dirty = true; },
    look(view: ThreadView) {
      if (cached === undefined || dirty || blind) {
        cached = read();
        dirty = false;
      }
      const delta = offset() - cached.at;
      return { ...cached, view: { top: view.top + delta, bottom: view.bottom + delta } };
    },
  };
}

/** The scroller's visible box, its bottom above the sticky action bar or the reply dock. */
export function viewOf(scroller: HTMLElement, names: Pick<ThreadDomNames, "stops" | "stopsRoot"> = THREAD_DOM): ThreadView {
  const top = cssRect(scroller).top;
  let bottom = top + scroller.clientHeight;
  const root = names.stopsRoot === undefined ? scroller : scroller.closest(names.stopsRoot);
  for (const el of root?.querySelectorAll(names.stops) ?? []) {
    const r = cssRect(el);
    if (r.height > 0 && r.top > top && r.top < bottom) bottom = r.top;
  }
  return { top, bottom };
}

const unreadIn = (scroller: HTMLElement): Set<string> =>
  new Set([...scroller.querySelectorAll<HTMLElement>("[data-conv-id][data-unseen]")].map((el) => el.dataset.convId!));

/**
 * A MARK UNREAD HOLDS FOR THE VIEW'S VISIT, as News holds it (`StreamShell`'s kept set): a message is not
 * entered again by a landing's rest or an arrow scroll of the column while the view stays open. An open,
 * ↵, →, a press or a hand scroll in it still enters it, and the rule reads it. One per view visit, handed
 * to the reader in the wiring. Fed by message id only: the view's own Mark unread doors (`u`, a panel's
 * ⋯, a pick's Mark unread, the bar's), and the shown message's own flag turning unread while it stays
 * shown (another device's, {@link useUnreadTurn}). Never by the reader's DOM: its one article is reused
 * across letters, and a switch of letter looked like the new one turning unread.
 */
export interface UnreadHold {
  /** These were marked unread: held for the rest of the visit. */
  add: (ids: Iterable<string>) => void;
  /** Does `scroller` show a held message that is still unread? */
  shows: (scroller: HTMLElement | null | undefined) => boolean;
}

export function createUnreadHold(): UnreadHold {
  const held = new Set<string>();
  return {
    add: (ids) => { for (const id of ids) held.add(id); },
    shows: (scroller) => !!scroller && held.size > 0 && [...unreadIn(scroller)].some((id) => held.has(id)),
  };
}

/**
 * THE SHOWN MESSAGE'S OWN TURN TO UNREAD — another device's Mark unread reaching the mirror while the
 * reader shows it (or an Undo of its read): the same id, read at the last commit, unread now. Another
 * message shown is no turn, whatever it is.
 */
export function useUnreadTurn(hold: UnreadHold, shown: Pick<EngineMessage, "id" | "unread"> | null | undefined): void {
  const last = useRef<{ id: string; unread: boolean } | null>(null);
  const id = shown?.id ?? null;
  const unread = shown?.unread === true;
  useEffect(() => {
    const was = last.current;
    if (id !== null && was?.id === id && !was.unread && unread) hold.add([id]);
    last.current = id === null ? null : { id, unread };
  }, [hold, id, unread]);
}

const editable = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");

const NOTHING: ReadonlySet<string> = new Set();

/** A verb or a link, not reading: the bar, the reply dock, a menu, any button, field or hyperlink. */
const pressControl = (names: ThreadDomNames): string =>
  `${names.stops}, [role='menu'], button, [role='button'], [role='menuitem'], input, textarea, select, [contenteditable], a[href], a.msg-link`;
const PRESS_CONTROL = pressControl(THREAD_DOM);

/** Does a press here enter the visit: on a message's own panel (not a control in it), or on the scroller's own box (its scrollbar)? */
export function pressEnters(scroller: HTMLElement, target: EventTarget | null, names: ThreadDomNames = THREAD_DOM): boolean {
  if (target === scroller) return true;
  if (!(target instanceof Element) || !scroller.contains(target)) return false;
  const control = target.closest(names === THREAD_DOM ? PRESS_CONTROL : pressControl(names));
  if (control !== null && scroller.contains(control)) return false;
  const panel = target.closest("[data-conv-id]");
  return panel !== null && scroller.contains(panel);
}

export function createThreadReadDom(o: ThreadReadDomOptions): ThreadReadDom {
  const { scroller, record } = o;
  const names = o.names ?? THREAD_DOM;
  const controls = names === THREAD_DOM ? PRESS_CONTROL : pressControl(names);
  const doc = scroller.ownerDocument;
  const win = doc.defaultView ?? window;
  const now = o.now ?? (() => threadReadTime.now());
  const frameHovered = o.frameHovered ?? (() => frameEngaged(scroller));
  const documentFocused = o.documentFocused ?? (() => doc.hasFocus());
  const visible = o.visible ?? (() => doc.visibilityState !== "hidden");
  const frame = o.frame ?? ((run: () => void) => nextFrame(win, run));
  const after = o.after ?? ((ms: number, run: () => void) => threadReadTime.after(ms, run));
  let live = true;
  let pending: (() => void) | null = null;
  let dwell: (() => void) | null = null;

  const never = Number.NEGATIVE_INFINITY;
  /** The person's own last input in the reader: a wheel, a touch, a press, a scroll of theirs. */
  let lastHand = never;
  /** Can the person be reading: the tab shown, and the window focused or under their hand just now. */
  const attended = (t: number): boolean => visible() && (documentFocused() || t - lastHand <= EVIDENCE_WINDOW_MS);

  const panels = panelGeometry(scroller, names);
  let shape = panels.initial;
  /** A dwell under way is looked at again when it is done. */
  const schedule = (): void => {
    dwell?.();
    dwell = null;
    const due = record.due;
    if (due === null || !live) return;
    dwell = after(Math.max(0, due - now()) + 1, () => { dwell = null; poke(); });
  };
  const look = (): void => {
    pending = null;
    if (!live) return;
    const t = now();
    const view = attended(t) ? viewOf(scroller, names) : null;
    if (view === null || view.bottom - view.top <= 0) {
      // Nobody can be seeing this (or nothing is laid out): every dwell starts over.
      record.observe([], null, NOTHING, t);
      schedule();
      return;
    }
    const seen = panels.look(view);
    if (seen.shape !== shape) {
      shape = seen.shape;
      poke();
      return;
    }
    const ids = record.observe(seen.panels, seen.view, seen.unread, t);
    if (ids.length > 0) o.onRead(ids);
    schedule();
  };
  const poke = (): void => {
    if (!live || pending) return;
    pending = frame(look);
  };
  const enter = (): void => {
    lastHand = now();
    o.onEnter();
    poke();
  };

  /* THE REST (`restMs`): a landing looked at and not acted on is entered. A command — a key the app
     took, a press on a control — ends it for this landing; the window going away starts it over; a
     page modal standing over it (the palette, a dialog), or a message on it held unread for the visit
     (`held`), keeps it from entering. */
  let resting = o.restMs !== undefined;
  let rest: (() => void) | null = null;
  const restable = (): boolean =>
    resting && live && !record.entered && visible() && documentFocused() && pageModal(doc) === null && !(o.held?.() ?? false);
  /* The rest's and the stay's own timer, the wall clock's: never the dwell's (`after`), which a test passes by hand. */
  const wait = (ms: number, run: () => void): (() => void) => {
    const t = setTimeout(run, ms);
    return () => clearTimeout(t);
  };
  const armRest = (): void => {
    rest?.();
    rest = null;
    if (!restable()) return;
    rest = wait(o.restMs!, () => {
      rest = null;
      const v = viewOf(scroller, names);
      if (!restable() || v.bottom - v.top <= 0) return;
      resting = false;
      (o.onRest ?? o.onEnter)();
      poke();
    });
  };
  const endRest = (): void => {
    resting = false;
    rest?.();
    rest = null;
  };

  let lastEvidence = never;
  let lastFocus = never;
  let lastSelection = never;
  let lastKey = never;
  const geometry = (): readonly number[] => [scroller.scrollHeight, scroller.clientHeight, scroller.clientWidth];
  let geo = geometry();
  let lastResize = never;

  /** Was this scroll the person's? See the header. */
  const evidenced = (t: number, steady: boolean): boolean => {
    if (stampLive(scroller)) return false;
    if (t - lastResize <= EVIDENCE_WINDOW_MS || !steady) return false;
    if (t - lastEvidence <= EVIDENCE_WINDOW_MS) return true;
    const quiet = t - Math.max(lastFocus, lastSelection, lastKey) > EVIDENCE_WINDOW_MS;
    return quiet && frameHovered() && documentFocused();
  };
  const onHand = (): void => {
    lastEvidence = now();
    enter();
  };
  /* A zoom or a sideways wheel is no reading hand: only a vertical wheel enters. */
  const onWheel = (e: WheelEvent): void => {
    if (verticalReadingWheel(e)) onHand();
  };
  /* Bubbling on the window, after the app's own key map: a key it took is not a native scroll. */
  const onKeyFree = (e: KeyboardEvent): void => {
    // Only a key this adapter saw begin: the key that made the landing renders it mid-dispatch.
    if (e.defaultPrevented) { if (began.has(e)) endRest(); }
    // The input method may still own a composing key, as when opening or restoring a letter.
    else if (releasesReaderPosition(e) && SCROLL_KEYS.has(e.key) && !editable(e.target) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // An Element target owns the key only when the path reaches this scroller; window and document keys stay eligible.
      if (!(e.target instanceof Element) || e.composedPath().includes(scroller)) lastEvidence = now();
    }
  };
  /* A key, a focus move or a selection change voids the evidence: what scrolls next may be theirs. */
  const began = new WeakSet<Event>();
  const onKeyAny = (e: Event): void => { began.add(e); lastKey = now(); lastEvidence = never; poke(); };
  const onFocus = (e: FocusEvent): void => {
    if (e.target === scroller) return;
    lastFocus = now();
    lastEvidence = never;
  };
  const selection = (): readonly unknown[] => {
    const sel = doc.getSelection();
    return sel ? [sel.anchorNode, sel.anchorOffset, sel.focusNode, sel.focusOffset] : [];
  };
  let lastSel = selection();
  const selectionMoved = (): boolean => {
    const next = selection();
    const moved = next.length !== lastSel.length || next.some((v, i) => v !== lastSel[i]);
    lastSel = next;
    return moved;
  };
  const onSelection = (): void => { lastSelection = now(); lastSel = selection(); lastEvidence = never; };
  const invalidate = (): void => { panels.invalidate(); poke(); };
  const onResize = (): void => { lastResize = now(); invalidate(); };
  /* A window that comes or goes: while nobody can attend, the dwell is cancelled here and now, so a
     frame that arrives after the tab hid credits nothing. */
  const onAttention = (): void => {
    const t = now();
    if (!attended(t)) {
      record.observe([], null, NOTHING, t);
      schedule();
    }
    armRest();
    poke();
  };
  const onScroll = (): void => {
    const t = now();
    if (selectionMoved()) { lastSelection = t; lastEvidence = never; }
    const g = geometry();
    const human = evidenced(t, g.every((v, i) => v === geo[i]));
    geo = g;
    if (human) {
      o.onHumanScroll?.();
      enter();
    }
    poke();
  };

  /* A context press (right or middle button) opens a menu, not a look: it ends the landing rest and enters nothing. */
  const onPress = (e: Event): void => {
    if (e instanceof MouseEvent && e.button > 0) {
      endRest();
      return;
    }
    if (pressEnters(scroller, e.target, names)) enter();
  };
  const onTouch = (e: Event): void => { if (pressEnters(scroller, e.target, names)) onHand(); };
  /* A press on a control in the reader, or anywhere outside it (the list, a drag, the rail), ends the rest. */
  const onAnyPress = (e: Event): void => {
    const t = e.target;
    const inside = t instanceof Node && scroller.contains(t);
    if (!inside || (t instanceof Element && t.closest(controls) !== null)) endRest();
  };
  /* A drag enters through the scroll it makes, so a tap's jitter on the bar enters nothing. */
  const onDrag = (): void => { lastEvidence = now(); };

  const passive = { passive: true } as const;
  scroller.addEventListener("wheel", onWheel, passive);
  scroller.addEventListener("touchstart", onTouch, passive);
  scroller.addEventListener("touchmove", onDrag, passive);
  scroller.addEventListener("pointerdown", onPress, passive);
  scroller.addEventListener("scroll", onScroll, passive);
  win.addEventListener("keydown", onKeyFree);
  win.addEventListener("keydown", onKeyAny, true);
  doc.addEventListener("pointerdown", onAnyPress, true);
  doc.addEventListener("touchstart", onAnyPress, true);
  doc.addEventListener("focusin", onFocus, true);
  doc.addEventListener("selectionchange", onSelection);
  doc.addEventListener("visibilitychange", onAttention);
  win.addEventListener("focus", onAttention);
  win.addEventListener("blur", onAttention);
  win.addEventListener("resize", onResize);
  const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(invalidate);
  resized?.observe(scroller);
  const watched = new Set<Element>();
  const watchPanels = () => {
    const next = new Set<Element>([...scroller.children, ...scroller.querySelectorAll("[data-conv-id]")]);
    for (const node of watched) {
      if (next.has(node)) continue;
      resized?.unobserve(node);
      watched.delete(node);
    }
    for (const node of next) {
      if (watched.has(node)) continue;
      resized?.observe(node);
      watched.add(node);
    }
  };
  watchPanels();
  const mutated = typeof MutationObserver === "undefined" ? null : new MutationObserver((records) => {
    if (records.some((record) => record.type === "childList")) watchPanels();
    invalidate();
  });
  mutated?.observe(scroller, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ["data-unseen", "data-body-ready", "data-body-pending", "class", "style"],
  });
  mutated?.observe(doc.documentElement, { attributes: true, attributeFilter: ["style", "data-face"] });
  armRest();
  let stay = o.restMs === undefined || !o.onStay ? null : wait(o.restMs, () => { stay = null; o.onStay!(); });
  poke();

  return {
    scroller,
    poke: invalidate,
    dispose: () => {
      live = false;
      pending?.();
      pending = null;
      dwell?.();
      dwell = null;
      rest?.();
      rest = null;
      stay?.();
      stay = null;
      resized?.disconnect();
      mutated?.disconnect();
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("touchstart", onTouch);
      scroller.removeEventListener("touchmove", onDrag);
      scroller.removeEventListener("pointerdown", onPress);
      scroller.removeEventListener("scroll", onScroll);
      win.removeEventListener("keydown", onKeyFree);
      win.removeEventListener("keydown", onKeyAny, true);
      doc.removeEventListener("pointerdown", onAnyPress, true);
      doc.removeEventListener("touchstart", onAnyPress, true);
      doc.removeEventListener("focusin", onFocus, true);
      doc.removeEventListener("selectionchange", onSelection);
      doc.removeEventListener("visibilitychange", onAttention);
      win.removeEventListener("focus", onAttention);
      win.removeEventListener("blur", onAttention);
      win.removeEventListener("resize", onResize);
    },
  };
}

/** What a pane is handed where the rule runs: the visit's record and its two report-ups. */
export interface ThreadReadWiring {
  /** `"tint"`: the Ohbox's unread wash, squares and spoken "unread"; `"dot"`: the reader keeps its unread dot. */
  look: "tint" | "dot";
  record: ThreadRead;
  onRead: (ids: string[]) => void;
  onEnter: () => void;
  /** A panel's ⋯ Mark unread, by that panel's id. */
  onMarkUnread: (id: string) => void;
  /** The conversation's place, shared by the reader's squares and its list row's (`thread-walk-channel.ts`). */
  walk?: ThreadWalkChannel;
  /** A landing the rest may enter ({@link LANDING_REST_MS}); absent, only an open, a press or a hand scroll enters. */
  restMs?: number;
  /** A landing not entered yet: the panels ask for no embedded picture (a mailbox connection each). */
  previewing?: boolean;
  /** The cursor stayed the rest's length on this landing, entered or not. */
  onStay?: () => void;
  /** The view's Mark-unread hold: the rest never enters a landing showing a held message. */
  hold?: UnreadHold;
}

/** The shell's `markSeen`, as a reader visit writes through it. */
export type ReaderMarkSeen = (ids: string[], unread: boolean, via?: "glance", readRow?: string) => unknown;

/**
 * THE VISIT OF A READER OFF THE OHBOX — Folder, History, a tag, the triage piles and the sheet over
 * them. One record per shown message, unentered until `enter` (an open, ↵, → into the column) or the
 * adapter's own press, wheel or hand scroll. `land` marks a visit a step key made (↓/↑, j/k): it is
 * entered once the cursor rests on it ({@link LANDING_REST_MS}). A pending landing survives a delayed
 * address until its letter is shown, a different letter replaces the one shown at the key press, or
 * another landing takes its place. Leaving a shown letter ends its visit, and coming back starts over.
 * An `enter` for an id the next commit does not show is dropped. Reads go out as glances naming the
 * shown message as the row read (`readRow`), so an Ohbox letter read here is an open read. A letter
 * marked unread (a panel's ⋯, the bar's `holdUnread`, or its own flag turning while shown) is held for the view's visit
 * ({@link UnreadHold}): neither a rest nor an arrow scroll (`keyScroll`) enters it again.
 */
export function useReaderVisit({ shown, markSeen }: {
  shown: EngineMessage | null;
  markSeen: ReaderMarkSeen;
}): {
  wiring: ThreadReadWiring | null;
  enter: (id: string) => void;
  land: (id: string) => void;
  keyScroll: (id: string, scroller: HTMLElement | null) => void;
  holdUnread: (id: string) => void;
} {
  const [hold] = useState(createUnreadHold);
  useUnreadTurn(hold, shown);
  /** The view's own Mark unread of `id` (the bar's switch): held for the visit. */
  const holdUnread = useCallback((id: string) => hold.add([id]), [hold]);
  const records = useRef(new Map<string, ThreadRead>());
  const [, bump] = useState(0);
  const write = useRef(markSeen);
  write.current = markSeen;
  const shownId = shown?.id ?? null;
  const recordFor = (id: string): ThreadRead => {
    const r = records.current.get(id) ?? createThreadRead();
    records.current.set(id, r);
    return r;
  };
  const pendingLanding = useRef<{ id: string; from: string | null } | null>(null);
  useEffect(() => {
    const landing = pendingLanding.current;
    if (landing !== null && (shownId === landing.id || (shownId !== null && shownId !== landing.from))) {
      pendingLanding.current = null;
    }
    for (const id of records.current.keys()) {
      if (id !== shownId && id !== pendingLanding.current?.id) records.current.delete(id);
    }
  });
  const enter = useCallback((id: string) => {
    const r = records.current.get(id) ?? createThreadRead();
    records.current.set(id, r);
    if (r.entered) return;
    r.enter(threadReadTime.now());
    bump((n) => n + 1);
  }, []);
  const landings = useRef(new WeakSet<ThreadRead>());
  const land = useStableCallback((id: string) => {
    pendingLanding.current = { id, from: shownId };
    const r = records.current.get(id) ?? createThreadRead();
    records.current.set(id, r);
    if (landings.current.has(r)) return;
    landings.current.add(r);
    bump((n) => n + 1);
  });
  /** ↑/↓ scrolled the column (`zone-nav`'s `onScrollKey`): entered, as a rested landing is, unless it shows a held letter. */
  const keyScroll = useCallback((id: string, scroller: HTMLElement | null) => {
    if (!hold.shows(scroller)) enter(id);
  }, [hold, enter]);
  /** The landing the cursor stayed the rest's length on: its pictures load. */
  const [stayed, setStayed] = useState<ThreadRead | null>(null);
  const record = shownId === null ? null : recordFor(shownId);
  const landed = record !== null && landings.current.has(record);
  const entered = record?.entered ?? false;
  const wiring = useMemo<ThreadReadWiring | null>(() => (record === null || shownId === null ? null : {
    look: "dot",
    record,
    hold,
    onEnter: () => enter(shownId),
    onRead: (ids) => { void write.current(ids, false, "glance", shownId); },
    onMarkUnread: (id) => {
      record.keepUnread(id);
      hold.add([id]);
      void write.current([id], true);
    },
    ...(landed ? { restMs: LANDING_REST_MS, previewing: !entered && stayed !== record, onStay: () => setStayed(record) } : {}),
  }), [record, hold, shownId, enter, landed, entered, stayed]);
  return { wiring, enter, land, keyScroll, holdUnread };
}

/**
 * The adapter, mounted per record and scroller. Absent `wiring` (Trash, the Screener's preview, the
 * streams) mounts nothing. `entered` re-looks once the visit is entered from outside
 * (↵, a click on the row).
 */
export function useThreadRead({
  scroller, wiring, active, onHumanScroll, names,
}: {
  scroller?: RefObject<HTMLElement | null>;
  wiring?: ThreadReadWiring;
  active: boolean;
  onHumanScroll?: () => void;
  /** Where the column's parts are; absent, today's reader's classes. Held for the adapter's life: a constant. */
  names?: ThreadDomNames;
}): void {
  const latest = useRef(wiring);
  latest.current = wiring;
  const human = useRef(onHumanScroll);
  human.current = onHumanScroll;
  const record = wiring?.record;
  const restMs = wiring?.restMs;
  const core = useRef<ThreadReadDom | null>(null);
  useEffect(() => {
    const el = scroller?.current;
    if (!active || !record || !el) return;
    const c = createThreadReadDom({
      scroller: el,
      record,
      ...(names ? { names } : {}),
      onRead: (ids) => latest.current?.onRead(ids),
      onEnter: () => latest.current?.onEnter(),
      onHumanScroll: () => human.current?.(),
      held: () => latest.current?.hold?.shows(el) ?? false,
      restMs,
      onRest: () => { if (latest.current?.record === record) latest.current.onEnter(); },
      onStay: () => { if (latest.current?.record === record) latest.current.onStay?.(); },
    });
    core.current = c;
    return () => {
      if (core.current === c) core.current = null;
      c.dispose();
    };
  }, [scroller, record, active, restMs, names]);
  const entered = record?.entered ?? false;
  useEffect(() => {
    if (entered) core.current?.poke();
  }, [entered]);
}
