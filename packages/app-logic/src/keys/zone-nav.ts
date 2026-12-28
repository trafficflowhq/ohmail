"use client";

/**
 * The spatial model — three focus zones (menu rail ←→ list ←→ open message), walked with the
 * arrows: ←/→ between zones, ↑/↓ within one, Enter activates, Escape walks back left. Views declare
 * it with {@link useZoneNav}; every key is an ordinary `KeyBinding` dispatched by `keymap.tsx`, so
 * the `?` sheet documents the zone keys and single-key shortcuts keep precedence. The zone is
 * DERIVED from real focus, never parallel state: a stored flag needs resynchronising after every
 * click and Tab, and each miss leaves the arrows acting on a zone the user can see they are not
 * in. Every move is a genuine focus change (real `<button>`s, a labelled `tabIndex={-1}` region),
 * which is the whole accessibility story.
 */

/**
 * `focus()` on a `display:none` element is refused by the browser, so a hidden zone simply does
 * not move — no second copy of the layout's breakpoints; where the reading column is hidden the
 * view supplies `onHiddenEnter`, its deliberate open, because at that width "into the message"
 * and "open the message" are the same request. No binding here sets `inInput`, so arrows in a
 * field keep their native caret. Arrow selection rides `selectByUser`, so the dwell guard applies
 * to a flick through five messages exactly as it applies to j/k; stepping INTO the message with →
 * is explicit engagement, and the view arms its read in `onEnter` — never a second write path.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { isTypingTarget, useOptionalKeyBindings, type KeyBinding } from "./keymap.js";
import { railLayout } from "../layout/narrow.js";
import { scrollIntoViewProgrammatically, scrollProgrammatically } from "../session/programmatic-scroll.js";
import { queryVisible } from "../lists/visible-dom.js";
import { pageModal } from "../session/modal-gate.js";
import type { Translator } from "../text/translator.js";

/**
 * `"none"` is the fourth answer: a dialog is layered ABOVE the open reader (a screening
 * panel, a popover) and owns its own keys — every zone binding stands down rather than
 * scrolling an obscured sheet or walking a buried list. It exists only while a reader
 * overlay and a higher layer are BOTH standing; everywhere else the three spatial zones
 * partition the screen.
 */
export type Zone = "rail" | "list" | "reader" | "none";

/**
 * How far one ↑/↓ press moves the open message, in px. 48 = three 16px text lines — Firefox's
 * native arrow-scroll unit, within a few px of Chrome's 40: small enough that a held key reads as
 * continuous flow, big enough that a single press visibly moves. Applied as an instant `scrollTop`
 * assignment (the shared Reader prefers the same primitive) so key-repeat never queues smooth
 * animations against each other. A thread needs no "next message" step: the conversation is one
 * flat column of full-body panels in one scroller, so scrolling past the end of one message IS
 * arriving at the next.
 */
export const READER_SCROLL_STEP = 48;

/**
 * WHERE THE RAIL STANDS, said by the shell that draws it (`setRailZone`). `rail` is every box whose focus is the rail
 * zone; `current` the entry of the place on screen inside it; `up` the rail put up over the app (it holds the keys
 * while it stands). `side` says whether a rail stands at the side at this width: where none does, a step toward the
 * rail puts the whole rail up. Left unsaid, the zone walk reads today's shell's rail, its drawer by the window's width.
 */
export interface RailZone {
  readonly rail: string;
  readonly current: string;
  readonly up: string;
  readonly side: boolean;
}
const TODAYS_RAIL = { rail: ".rail", current: ".ritem.on", up: ".rail.open" } as const;
let railZone: RailZone | null = null;
const RAIL = (): string => railZone?.rail ?? TODAYS_RAIL.rail;
const RAIL_UP = (): string => railZone?.up ?? TODAYS_RAIL.up;
const RAIL_CURRENT = (): string => railZone?.current ?? TODAYS_RAIL.current;

/** The shell says where its rail stands, or `null` when it leaves. */
export function setRailZone(zone: RailZone | null): void {
  railZone = zone;
  refresh();
}

/* ── the derived zone, as an external store ──────────────────────────────────────────────
   Module-level rather than context so the views (which declare bindings) and any future
   reader of `currentZone` share one derivation without a provider mounted above them — the
   same reason the keymap keeps one listener. `readerGeography` is the mounted view's
   open-message selector; exactly one view is mounted at a time, so a plain slot is the
   honest shape and a registry of them would imply a concurrency that cannot occur. */
let readerGeography: string | null = null;
/* Where the mounted view's walk back to the list lands (its `listFocusSelector`). */
let listGeography = ".view .row.sel";
let zone: Zone = "list";
const subscribers = new Set<() => void>();

/**
 * The shell's full-screen reader sheet. Its EXISTENCE decides the zone, not focus inside it:
 * the sheet opens without taking focus (↑/↓ could not scroll the visible
 * sheet until the user first tabbed into it), so while it stands the zone IS "reader",
 * wherever the opening gesture left the caret. The two bindings that would move focus into
 * the surfaces UNDER the sheet keep a dispatch-time gate (`noReaderOverlay`) — every other
 * rail/list key is already declared inert by the zone itself.
 */
let readerSheet: string | null = null;
const READER_OVERLAY = (): string => readerSheet ?? ".reader";
/**
 * The frame says where its sheet stands (the letter over the list at one column: its scroller), or `null` when it
 * leaves; left unsaid, the walk reads today's shell's `.reader`. Said as the rail's place is (`setRailZone`).
 */
export function setReaderSheet(selector: string | null): void {
  readerSheet = selector;
  refresh();
}
function noReaderOverlay(): boolean {
  return typeof document === "undefined" || queryVisible(READER_OVERLAY()) == null;
}

const LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"]';

function inReaderSheet(sheet: Element, element: Element): boolean {
  if (sheet.contains(element)) return element.closest(LAYER) === sheet.closest(LAYER);
  const dialog = sheet.closest('[role="dialog"]');
  return dialog !== null && element.closest(LAYER) === dialog;
}

/** Where the keys are at this moment, read from the focus. */
export function computeZone(): Zone {
  if (typeof document === "undefined") return "list";
  const el = document.activeElement;
  const sheet = queryVisible(READER_OVERLAY());
  if (sheet) {
    // The sheet owns the screen — unless something is layered ABOVE it. Document order is
    // half the layering truth: the shell renders every higher surface (screening panels,
    // popovers, the tag picker) AFTER the reader element, so only focus in a node the sheet
    // PRECEDES can be a layer above it. The other half is that the node
    // must BE a layer: the toast's live regions are mounted after the whole shell
    // (`role="status"`) and Tab can land on an Undo button there, which must not
    // silence the visible reader. Every genuine
    // higher surface here is a dialog or menu and carries the role — the shell's own a11y
    // rule, leaned on rather than a second list of overlay class names. Focus in a layer
    // suspends the walk whole ("none"); everything else leaves the sheet in charge.
    if (!(el instanceof Element) || el === document.body) return "reader";
    if (inReaderSheet(sheet, el)) return "reader";
    // AN OPEN DRAWER OUTRANKS THE SHEET (review finding, round 2): at the Zero push tier
    // the summoned rail stacks ABOVE the re-housed reader and holds real focus, and calling
    // that focus "reader" scrolled the sheet with keys aimed at visible navigation. The
    // guard is the drawer's own open state, not a layout read — in classic the full-screen
    // sheet covers the ≡ and this state is not reachable by pointer, and if focus is ever
    // IN an open drawer, the drawer is what the keys should serve there too.
    if (el.closest(RAIL()) && queryVisible(RAIL_UP()) != null) return "rail";
    const pos = sheet.compareDocumentPosition(el);
    if ((pos & Node.DOCUMENT_POSITION_PRECEDING) !== 0) return "reader";
    return el.closest(LAYER) ? "none" : "reader";
  }
  if (!(el instanceof Element) || el === document.body) return "list";
  if (el.closest(RAIL())) return "rail";
  if (readerGeography && el.closest(readerGeography)) return "reader";
  return "list";
}

/**
 * THE MOBILE DRAWER IS OFF-CANVAS BY TRANSFORM, NOT `display:none` — so the focus-refusal
 * guard that protects every other hidden surface here does not fire: a translated button
 * accepts `focus()` happily, and ← from the list would put real focus into a drawer nobody
 * can see, without opening it. The DRAWER question `narrow.ts` answers (below 1024 the rail is a
 * drawer — not the views' column question, which turns at 700 since the width ladder), plus
 * the drawer's own open flag (`.rail.open`, set by the shell) — entering the rail by key is
 * allowed exactly where the rail is on screen.
 */
function railHidden(): boolean {
  if (railZone === null) {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    if (!railLayout().drawer) return false;
  } else if (railZone.side) return false;
  return queryVisible(RAIL_UP()) == null;
}

/**
 * THE DRAWER SUMMON — `h` keeps its one meaning (MONO-PLAN §12: "toward the rail", which where the rail is a
 * drawer means drawer-in). Below 1024px the full rail is a summoned drawer in both layouts (classic's ≡; zero's ribbon,
 * off canvas under 392px), so "step into the rail" where the full rail is not standing means SUMMON it, not focus a
 * translated button nobody can see. A module-level seam the shell registers (`shell-keys.tsx`); with none registered
 * `enterRail` refuses. Zone-nav itself never asks the appearance, which keeps the census's zone model appearance-free.
 */
let railSummon: (() => void) | null = null;
/** The one retry pending from {@link focusRailWhenOpen}, so a cancelled walk can be silenced. */
let summonWalk: ReturnType<typeof setTimeout> | null = null;
/** The capture guard on the drawer's own input, lifted by the same cleanup as the timer. */
let summonGuard: ((event: Event) => void) | null = null;
function cancelSummonWalk(): void {
  if (summonWalk !== null) clearTimeout(summonWalk);
  summonWalk = null;
  if (summonGuard !== null) {
    globalThis.removeEventListener("pointerdown", summonGuard, true);
    globalThis.removeEventListener("keydown", summonGuard, true);
    summonGuard = null;
  }
}
export function setRailSummon(fn: (() => void) | null): void {
  if (fn === null) cancelSummonWalk();
  railSummon = fn;
}

/**
 * THE LETTER BESIDE THE LIST: the frame's close while a letter stands open beside its list (two columns). Escape from
 * the list closes it before it walks on to the rail; the place's own Escape (a picked set) and the walk back from the
 * letter come first, as today's shell had them. A module-level seam the frame registers, as the summon above.
 */
let besideClose: (() => void) | null = null;
export function setBesideClose(close: (() => void) | null): void {
  besideClose = close;
  for (const notify of subscribers) notify();
}

function refresh(): void {
  const next = computeZone();
  if (next === zone) return;
  zone = next;
  for (const notify of subscribers) notify();
}

function subscribe(notify: () => void): () => void {
  subscribers.add(notify);
  return () => subscribers.delete(notify);
}

export function currentZone(): Zone {
  return zone;
}

/** The zone, live — re-renders the caller when focus crosses a zone boundary. */
export function useZone(): Zone {
  return useSyncExternalStore(subscribe, currentZone, () => "list");
}

/** Whether the zone is `z` — re-renders the caller only when that answer flips. */
export function useZoneIs(z: Zone): boolean {
  return useSyncExternalStore(subscribe, () => zone === z, () => z === "list");
}

/**
 * FOCUS-BORDER-AS-CURSOR, THE MECHANISM (mono Phase 1) — the derived zone, REFLECTED ONTO THE DOCUMENT so CSS can
 * paint which tile the keys land in. The deep prototype does exactly this (`document.documentElement.dataset.tile`),
 * and the shipping shell adopts the same surface: `:root[data-zone="rail"|"list"|"reader"|"none"]`. `data-zone` is
 * FOCUS STATE, not appearance — it names where the keys land, which is one fact in every theme. How LOUDLY a theme
 * paints it is the appearance side, and that rides the contract's tokens alone (MONO-CONTRACT.md: teaching
 * intensity is the `--teach` token, focus loudness `--focus-w`/`--focus-offset`, all defined in the token
 * stylesheet's face blocks) — paper's quiet reading is `zone-cursor.css`; the mono face re-resolves the same
 * rules through its own token values.
 */

/**
 * Tokens change, the mechanism does not (the one-UI law: teaching intensity is a parameter, never a fork). A
 * component rather than an effect in `AppShell` so the subscription re-renders NOTHING — it returns null and writes
 * the attribute imperatively, the way the store itself is module-level: a focus crossing must not re-render a
 * six-thousand-line shell to move one attribute.
 */
export function ZoneCursor(): null {
  const zone = useZone();
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-zone", zone);
    return () => {
      root.removeAttribute("data-zone");
    };
  }, [zone]);
  /* The cursor keeps the DERIVATION live even where no view declares a zone config: the
     focus observers used to ride `useZoneNav` alone, so on a view without it (Compose) no
     focus move ever re-derived, and the attribute could stand on "rail" while the caret
     sat in a compose field (review finding, round 1). Same pair, same semantics as the
     hook's — Set semantics on the store make a second installation one refresh, not two. */
  useEffect(() => {
    const onFocusIn = (): void => refresh();
    const onFocusOut = (): void => {
      void Promise.resolve().then(refresh);
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    refresh();
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);
  return null;
}

/* ── focus movement ──────────────────────────────────────────────────────────────────────
   Every helper moves REAL focus and then trusts the derivation above. `focus()` on an
   element the browser will not focus (hidden, or removed between query and call) leaves
   `activeElement` where it was, so each helper checks whether the move actually happened
   rather than assuming — that check is the whole of the responsive guard. */

/** Focusable rail rows, in visual order. Collapsed groups are skipped by focus refusal. */
function railItems(): HTMLElement[] {
  // An open drawer holds the keys: the walk covers its own layer's buttons only, so a nested
  // menu's items stay the menu's to walk.
  const drawer = queryVisible<HTMLElement>(RAIL_UP());
  if (drawer) {
    const layer = drawer.closest(LAYER);
    return Array.from(drawer.querySelectorAll<HTMLElement>("button:not([disabled])")).filter(
      (el) => el.closest(LAYER) === layer,
    );
  }
  return Array.from(document.querySelectorAll<HTMLElement>(`:is(${RAIL()}) button:not([disabled])`));
}

/* `reveal` brings the element into sight once it has the focus: the rail's walk uses it, a row far
   down a long sidebar is otherwise focused below the fold. */
function tryFocus(el: HTMLElement | null | undefined, reveal = false): boolean {
  if (!el) return false;
  el.focus({ preventScroll: true });
  const took = document.activeElement === el;
  if (took && reveal) scrollIntoViewProgrammatically(el, { block: "nearest" });
  return took;
}

/**
 * FOCUS FOLLOWS THE SUMMON (review finding, round 1): the summon is a React state setter, so
 * the drawer exists only after the commit — a keypress-time focus attempt lands on
 * nothing and the zone stays "list", making the FIRST `h` a mere reveal and demanding a
 * second to enter. So the entry retries briefly until the drawer stands, then lands on
 * the active row exactly as {@link enterRail} does for a standing rail. `setTimeout`
 * rather than rAF: this must also run where the environment is not visual (jsdom), and
 * a 16ms cadence is one frame either way. Bounded — a drawer that never mounts (the
 * summon raced a close) stops asking after ~200ms and focus stays put, which fails QUIET.
 */
function focusRailWhenOpen(tries = 12): void {
  cancelSummonWalk();
  // Input inside the open drawer (a pointer or a Tab, Shift+Tab alike) ends the walk: the
  // person has a place there now, and the walk must not take it back.
  const guard = (event: Event): void => {
    const target = event.target;
    // The key that opened the drawer may still be held: its repeats are no step of the person's.
    if ("repeat" in event && event.repeat === true) return;
    if (target instanceof Element && target.closest(RAIL_UP())) cancelSummonWalk();
  };
  summonGuard = guard;
  globalThis.addEventListener("pointerdown", guard, true);
  globalThis.addEventListener("keydown", guard, true);
  const attempt = (): void => {
    summonWalk = null;
    const open = queryVisible<HTMLElement>(RAIL_UP());
    if (open) {
      cancelSummonWalk();
      if (tryFocus(open.querySelector<HTMLElement>(RAIL_CURRENT()), true)) return;
      const buttons = open.querySelectorAll<HTMLElement>("button:not([disabled])");
      for (let index = 0; index < buttons.length; index++) {
        if (tryFocus(buttons[index], true)) return;
      }
      return;
    }
    if (tries-- > 0) summonWalk = setTimeout(attempt, 16);
    else cancelSummonWalk();
  };
  summonWalk = setTimeout(attempt, 16);
}

/** Step into the rail, landing on the row for the view the reader is already in. */
function enterRail(): void {
  if (railHidden()) {
    // The drawer is the rail's reachable form here (see setRailSummon).
    if (railSummon) {
      railSummon();
      focusRailWhenOpen();
    }
    return;
  }
  const active = document.querySelector<HTMLElement>(`:is(${RAIL()}) ${RAIL_CURRENT()}`);
  if (tryFocus(active, true)) return;
  for (const el of railItems()) if (tryFocus(el, true)) return;
}

/**
 * A GO-TO BY KEY HANDS FOCUS BACK TO THE LIST. A rail row pressed earlier kept focus after `1` or
 * `g o` took the person elsewhere, so ↵ — the browser's activation of the focused button — opened
 * that row's section instead of the letter under the list cursor. Released to the body, which is
 * the list zone by derivation; focus anywhere but the rail is the person's own and stays.
 */
export function leaveRailAfterGoTo(): void {
  inRail()?.blur();
}

/** What holds the keys, where that is in the rail. */
function inRail(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const el = document.activeElement;
  return el instanceof HTMLElement && el.closest(RAIL()) ? el : null;
}

/**
 * THE KEYS LEAVE THE RAIL WITH IT: a rail taken down while it held the keys hands them to the mounted list's row (the
 * place where the walk back to the list lands), else to the page, which is the list zone by derivation. Focus
 * anywhere but the rail is the person's own and stays.
 */
export function leaveRail(): void {
  cancelSummonWalk();
  const el = inRail();
  if (el === null) return;
  if (tryFocus(queryVisible<HTMLElement>(listGeography))) return;
  el.blur();
}

/** ↑/↓ inside the rail: the next row that accepts focus, so a closed group is no stop. */
function railStep(dir: 1 | -1): void {
  // A step the person made outranks any still-pending initial-focus walk of the summon.
  cancelSummonWalk();
  const items = railItems();
  const cur = document.activeElement;
  const at = cur instanceof HTMLElement ? items.indexOf(cur) : -1;
  if (at < 0) {
    enterRail();
    return;
  }
  for (let i = at + dir; i >= 0 && i < items.length; i += dir) {
    if (tryFocus(items[i]!, true)) return;
  }
}

export interface ZoneListStep {
  /** Same contract as a binding's `disabled` — the sheet reads it. */
  disabled: boolean;
  run: () => void;
  /** The view's own next/prev wording, so ↓ and `j` document one vocabulary. */
  label: string;
}

/**
 * FOCUS FOLLOWS THE CURSOR WHILE A ROW OWNS FOCUS — and the defect this closes is concrete: → from the rail lands
 * real focus on the selected row; without this, the next ↓ moves the VIEW's cursor and leaves focus standing on the
 * old row, so Enter — the browser's own button activation — presses the row the reader has visibly left. Focus and
 * cursor must not be allowed to name two different messages. Keyed on the view's selected id and gated on "a row
 * button currently has focus": the mouse-and-letters flow (focus on body, j/k walking the virtual cursor) is
 * untouched, and a reader who entered the list BY FOCUS gets the row announced on every step — the roving walk over
 * the real `<button>` rows the views already render as `role`-carrying options. Runs after the render that moved the
 * cursor, so the `.sel` row it focuses is the new one.
 */
function useListFocusFollow(followId: string | null | undefined, selector: string): void {
  useEffect(() => {
    if (followId == null) return;
    const cur = document.activeElement;
    if (!(cur instanceof HTMLElement) || !cur.matches(".row, .scroller")) return;
    const sel = queryVisible<HTMLElement>(selector);
    // The list's own stop counts as in the list: the cursor that lands from there takes the ring.
    if (sel && sel !== cur && (cur.matches(".row") || cur.contains(sel))) sel.focus({ preventScroll: true });
  }, [followId, selector]);
}

export interface ZoneNavConfig {
  /**
   * ↑/↓ in the list zone — the view's j/k walk, so arrows and letters are one gesture.
   * `followId` is the view's selected id, for {@link useListFocusFollow}; a view whose rows
   * are not `.row` buttons may omit it and the follow never engages.
   */
  list?: { up: ZoneListStep; down: ZoneListStep; followId?: string | null };
  /** The open-message zone. Absent in the stream views, which have no third column. */
  reader?: {
    /** Focus target and default scroller of the open message. */
    selector: string;
    /** Focus can also lie in controls placed beside the open message's scroller. */
    focusSelector?: string;
    /** Where ↑/↓ scroll, when that is not `selector` itself (Settings: the view scroller). */
    scrollSelector?: string;
    /** Nothing is open — → into the pane is declared inert, and the sheet says so. */
    disabled: boolean;
    /** → landed in the pane: explicit engagement. The Ohbox arms its read here. */
    onEnter?: () => void;
    /** The pane is hidden at this width; → means the view's deliberate open instead. */
    onHiddenEnter?: () => void;
    /** The pane replaces the list at this width; leaving it restores the list through the view's own route. */
    onExit?: () => void;
    /** ↑/↓ scrolled the view's own column (never the sheet): the person reading on, as → is. */
    onScrollKey?: () => void;
  };
  /** Where "back to the list" lands focus. Default: the selected row. */
  listFocusSelector?: string;
}

/**
 * Declare the zone model for the mounted view. The view never re-renders for a zone change: the
 * bindings are built at dispatch time from the live zone, and the registry republishes their
 * shape when it moves. A view that gates its own keys on the zone reads {@link useZoneIs}.
 */
export function useZoneNav(t: Translator, cfg: ZoneNavConfig = {}): void {

  /* The mounted view owns the reader geography for as long as it is mounted. */
  const readerSelector = cfg.reader?.focusSelector ?? cfg.reader?.selector ?? null;
  const listSelector = cfg.listFocusSelector ?? ".view .row.sel";
  useEffect(() => {
    listGeography = listSelector;
    return () => {
      listGeography = ".view .row.sel";
    };
  }, [listSelector]);
  useEffect(() => {
    readerGeography = readerSelector;
    refresh();
    return () => {
      readerGeography = null;
      refresh();
    };
  }, [readerSelector]);

  /* The two observers that keep the derivation current. `focusout` fires before the next
     `activeElement` settles (a blur to `body` fires no `focusin` at all), so it re-reads on
     a microtask. Installed per mounted hook and ref-counted by Set semantics: one view at a
     time in practice, and a second caller would simply add the same two listeners once. */
  useEffect(() => {
    const onFocusIn = (): void => refresh();
    const onFocusOut = (): void => {
      void Promise.resolve().then(refresh);
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    refresh();
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  /* Re-derive after EVERY commit, not only on focus events. Geography changes move no focus
     of their own — the reader sheet unmounting leaves `activeElement` on `body` with no
     `focusout` fired (a removed node blurs silently), which would strand the store on
     "reader" and keep the list arrows declared inert after the sheet closed. But a geography
     change is always a React commit, and the commit is the moment to re-read where focus
     stands. `refresh()` notifies only on an actual change, so the steady state costs one
     `closest()` per commit and no render loop. */
  useEffect(() => {
    refresh();
  });

  /* Read through a ref at run time, the registry's own pattern (`Layer.get`): the closures
     below dispatch against the render that is on screen, never the mount's. */
  const latest = useRef(cfg);
  latest.current = cfg;

  useListFocusFollow(cfg.list?.followId, cfg.listFocusSelector ?? ".view .row.sel");

  const focusList = (): void => {
    const sel = latest.current.listFocusSelector ?? ".view .row.sel";
    if (tryFocus(queryVisible<HTMLElement>(sel))) return;
    // No row to stand on (a resting list, a stream): release focus to the body, which IS
    // the list zone by derivation. The view's own cursor highlight carries the indication.
    const cur = document.activeElement;
    if (cur instanceof HTMLElement) cur.blur();
  };

  const enterReader = (): void => {
    const r = latest.current.reader;
    if (!r || r.disabled) return;
    const pane = queryVisible<HTMLElement>(r.selector);
    if (tryFocus(pane)) {
      r.onEnter?.();
      return;
    }
    // The column is hidden at this width (or not rendered): "into the message" can only
    // mean the deliberate open, and the view says what that is.
    r.onHiddenEnter?.();
  };

  const leaveReader = (): void => {
    const exit = latest.current.reader?.onExit;
    if (exit) exit();
    else focusList();
  };

  const scrollReader = (dir: 1 | -1, page = false): void => {
    // The sheet outranks the column: while the full-screen reader stands, the zone is
    // "reader" wherever focus sits, and the thing to scroll is the sheet — never a column
    // standing `display:none` behind it. With no sheet, the zone can only be "reader"
    // through the view's own geography, and its declared scroller is the target.
    const sheet = queryVisible<HTMLElement>(READER_OVERLAY());
    const r = latest.current.reader;
    const el = sheet ?? (r ? queryVisible<HTMLElement>(r.scrollSelector ?? r.selector) : null);
    if (!el) return;
    const step = page
      ? Math.max(READER_SCROLL_STEP, el.clientHeight - READER_SCROLL_STEP)
      : READER_SCROLL_STEP;
    scrollProgrammatically(el, el.scrollTop + dir * step);
    if (!sheet) r?.onScrollKey?.();
  };

  /**
   * Two bindings per contested chord, gated to disjoint zones, so the `?` sheet shows the label for the zone the
   * reader is actually in — the dedup keeps the enabled one. h / l ARE THE ARROWS' LATERAL TWINS (the mono
   * keymap, Phase 1): The prototype's one-table grammar reads "h / l · ← / →: move tile focus", and the letters ride
   * HERE, beside the arrows they alias, rather than in a second table — same zone gates, same handlers, so the pair
   * cannot drift. Only the LATERAL axis gets letters: j/k already walk the list from the views' own bindings (view
   * scope, which wins over these), so a vertical twin here would be a third opinion about what j is. The letters obey
   * the typing guard exactly as every bare key does — `h` in a field types an h — which the arrows never needed; that
   * asymmetry is why the reader-scroll pair below has no letter twins (`inInput` scrolling is the arrows' alone).
   */
  const lateralTwins = (alias: "h" | "l") =>
    (b: KeyBinding): KeyBinding[] => [b, { ...b, chord: alias, inInput: false }];
  const left = lateralTwins("h");
  const right = lateralTwins("l");
  const build = (z: Zone): KeyBinding[] => {
    /* The open drawer's keys arrive through the modal boundary, which admits only `inModal`
       bindings; the pair below claims them exactly while the drawer itself is the page modal
       and the press landed on its own layer (a nested menu keeps its keys). */
    const drawer = z === "rail" ? queryVisible<HTMLElement>(RAIL_UP()) : null;
    const drawerKeys =
      drawer === null
        ? {}
        : {
            inModal: true,
            when: (e: KeyboardEvent): boolean => {
              // The drawer's own document: the pressed element lives inside it, so this is the
              // page's `document` without a restricted-global reading here.
              const doc = drawer.ownerDocument;
              return (
                e.target instanceof Element &&
                doc !== null &&
                drawer.contains(e.target) &&
                e.target.closest(LAYER) === drawer &&
                pageModal(doc) === drawer
              );
            },
          };
    const bindings: KeyBinding[] = [
      ...left({
        chord: "ArrowLeft",
        group: "navigate",
        label: t("zoneMenu"),
        disabled: z !== "list",
        run: enterRail,
      }),
      ...left({
        chord: "ArrowLeft",
        group: "navigate",
        label: t("zoneList"),
        disabled: z !== "reader",
        // Gated: with the SHEET standing the zone is "reader" too, and "back to the list"
        // would land real focus on a row behind a modal. The sheet's ← is nothing; its exit
        // is Escape, which the shell's overlay ladder owns.
        when: noReaderOverlay,
        run: leaveReader,
      }),
      ...right({
        chord: "ArrowRight",
        group: "navigate",
        label: t("zoneList"),
        disabled: z !== "rail",
        run: focusList,
      }),
      ...right({
        chord: "ArrowRight",
        group: "navigate",
        label: t("zoneRead"),
        disabled: z !== "list" || !cfg.reader || cfg.reader.disabled,
        run: enterReader,
      }),
      {
        chord: "ArrowUp",
        group: "navigate",
        label: t("zoneMenuUp"),
        disabled: z !== "rail",
        run: () => railStep(-1),
        ...drawerKeys,
      },
      {
        chord: "ArrowDown",
        group: "navigate",
        label: t("zoneMenuDown"),
        disabled: z !== "rail",
        run: () => railStep(1),
        ...drawerKeys,
      },
      /* Escape walks back left, one zone per press. It is registered at `global` scope like
         everything here, so every existing Escape wins first: the shell's overlay ladder
         (anything open on top), then the view's own (cancel the bulk row, clear the picked
         set) — this fires only when nothing nearer claimed the key. */
      {
        chord: "Escape",
        group: "navigate",
        label: t("zoneList"),
        disabled: z !== "reader",
        // Gated for ArrowLeft's reason — and the shell's overlay-scope Escape outranks this
        // binding anyway while anything is open; the gate keeps the fallthrough honest.
        when: noReaderOverlay,
        run: leaveReader,
      },
      {
        chord: "Escape",
        group: "app",
        label: t("escape"),
        disabled: z !== "list" || besideClose === null,
        run: () => besideClose?.(),
      },
      {
        chord: "Escape",
        group: "navigate",
        label: t("zoneMenu"),
        disabled: z !== "list",
        run: enterRail,
      },
    ];

    if (cfg.list) {
      bindings.push(
        {
          chord: "ArrowUp",
          group: "navigate",
          label: cfg.list.up.label,
          disabled: z !== "list" || cfg.list.up.disabled,
          run: () => latest.current.list?.up.run(),
        },
        {
          chord: "ArrowDown",
          group: "navigate",
          label: cfg.list.down.label,
          disabled: z !== "list" || cfg.list.down.disabled,
          run: () => latest.current.list?.down.run(),
        },
      );
    }

    /* Unconditional, unlike everything else the reader config guards: the STREAM views have no
       reading column, but the full-screen sheet can stand over any view, and while it does the
       zone is "reader" — a pair registered only under `cfg.reader` left the sheet unscrollable
       exactly there. With no sheet and no geography the zone is never
       "reader", so the pair stays declared-inert where it has nothing to scroll. */
    /* `inInput` + the `when` below, together: a keyboard search can open a hit in place while
       the search box keeps focus, so the typing target is a field BURIED UNDER the sheet — the
       pair must claim ↑/↓ there or the visible reader cannot scroll at all.
       A typing target INSIDE the sheet (an editor in the open message) keeps its native caret:
       the `when` yields for it, and with no sheet standing it yields for every field. */
    const scrollableTyping = (e: KeyboardEvent): boolean => {
      /* The conversation's squares are a toolbar of their own: ↑/↓ walk it while focus is in it. */
      if (e.target instanceof Element && e.target.closest(".thread-marks")) return false;
      if (!isTypingTarget(e.target)) return true;
      const el = e.target as HTMLElement;
      const sheet = queryVisible(READER_OVERLAY());
      return sheet !== null && !inReaderSheet(sheet, el);
    };
    bindings.push(
      {
        chord: "ArrowUp",
        group: "navigate",
        label: t("zoneScroll"),
        disabled: z !== "reader",
        inInput: true,
        when: scrollableTyping,
        run: () => scrollReader(-1),
      },
      {
        chord: "ArrowDown",
        group: "navigate",
        label: t("zoneScroll"),
        disabled: z !== "reader",
        inInput: true,
        when: scrollableTyping,
        run: () => scrollReader(1),
      },
      ...(["PageUp", "PageDown"] as const).map((chord): KeyBinding => ({
        chord,
        group: "navigate",
        label: t("zoneScroll"),
        disabled: z !== "reader",
        inInput: true,
        when: (event) => !isTypingTarget(event.target) || scrollableTyping(event),
        run: () => scrollReader(chord === "PageUp" ? -1 : 1, true),
      })),
    );
    return bindings;
  };

  /* Optional registration: the split views are also mounted with no keymap at all (bare
     view tests, keyboard-less hosts), where the zone model is simply absent — see the
     variant's own docs in `keymap.tsx`. Under the app's provider it registers exactly as
     `useKeyBindings` would. */
  useOptionalKeyBindings(() => build(zone), "global", subscribe);
}
