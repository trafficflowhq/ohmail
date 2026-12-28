/**
 * What every overlay owes the keyboard: the keys go into it as it opens, stay in it while it is
 * open, and go back to what opened it. A modal part takes them on every device; a menu or a phone
 * sheet leaves them where they are when a finger is used.
 */
import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { isComposingKey } from "./composing-key.js";

const CAN_FOCUS =
  ':is(a[href],button,input,textarea,select,iframe,[tabindex]):not(:disabled,input[type="hidden"]),details > summary:first-of-type';

/**
 * No one sees a control that is hidden, or that lies in something hidden or closed. The browser says so itself, a closed
 * `<details>` and hidden contents included; an engine without that answer is asked for the styles up to `box`.
 */
const shown = (el: HTMLElement, box: Element): boolean => {
  if (typeof el.checkVisibility === "function")
    return el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true });
  const win = el.ownerDocument.defaultView;
  if (!win) return true;
  const self = win.getComputedStyle(el);
  if (self.visibility === "hidden" || self.visibility === "collapse") return false;
  for (let at: HTMLElement | null = el; at; at = at.parentElement) {
    if (win.getComputedStyle(at).display === "none") return false;
    /* A closed disclosure hides everything but its first summary. */
    if (at instanceof HTMLDetailsElement && !at.open) {
      const head = at.querySelector(":scope > summary:first-of-type");
      if (!head || !head.contains(el)) return false;
    }
    if (at === box) return true;
  }
  return true;
};

/** Everything in `box` the keys can reach, in order. */
export const reachable = (box: Element): HTMLElement[] =>
  [...box.querySelectorAll<HTMLElement>(CAN_FOCUS)].filter(
    (el) => el.tabIndex >= 0 && !el.closest("[hidden], [inert]") && shown(el, box),
  );

/** True where the page says a finger is used: the kit's own stylesheet answers, not the host. */
export const onTouch = (el: Element): boolean =>
  getComputedStyle(el).getPropertyValue("--oh-touch").trim() === "1";

type First = (box: HTMLElement) => HTMLElement | null | undefined;
type Anchor = () => Element | null | undefined;

function holdBackground(panel: HTMLElement): () => void {
  const held: Element[] = [];
  for (let at: HTMLElement | null = panel; at && at !== document.body; at = at.parentElement) {
    for (const sibling of Array.from(at.parentElement?.children ?? [])) {
      if (sibling === at || sibling.hasAttribute("inert")) continue;
      sibling.setAttribute("inert", "");
      held.push(sibling);
    }
  }
  return () => {
    for (const sibling of held) sibling.removeAttribute("inert");
  };
}

/**
 * Moves the keys to `first(box)` when `open` turns true, and back to `anchor()`, or to what had
 * them, when it turns false or the overlay goes. `notOnTouch`: where a finger is used the keys stay
 * where they are (a menu, a phone sheet); a modal part never passes it. A live resolver can
 * pick the current return control after the toolbar changes.
 */
export function useOverlayFocus(
  open: boolean,
  box: RefObject<HTMLElement | null>,
  first: First,
  anchor?: Anchor,
  notOnTouch = false,
  inertBackground = false,
  resolveReturn?: Anchor,
): void {
  /* What is read as it opens: the newest of each, without opening again when one is handed in anew. */
  const how = useRef({ first, anchor, notOnTouch, resolveReturn });
  useLayoutEffect(() => {
    how.current = { first, anchor, notOnTouch, resolveReturn };
  });
  useLayoutEffect(() => {
    if (!open) return;
    /* A control that opened it takes the keys back; without one, whatever had them. */
    const holder = document.activeElement;
    const returnTo = how.current.anchor;
    const back = returnTo?.() ?? holder;
    const el = box.current;
    const stays = how.current.notOnTouch && el && onTouch(el);
    if (el && !stays) (how.current.first(el) ?? el).focus({ preventScroll: true });
    const release = el && inertBackground ? holdBackground(el) : undefined;
    return () => {
      release?.();
      /* The keys were left on this field where a finger is used: moving them now would blur it. */
      const kept =
        stays &&
        !how.current.resolveReturn &&
        holder?.isConnected &&
        holder !== document.body &&
        holder !== document.documentElement &&
        document.activeElement === holder &&
        !el?.contains(holder);
      if (kept) return;
      const target = how.current.resolveReturn?.() ?? (back?.isConnected ? back : returnTo?.());
      if (target instanceof HTMLElement && target.isConnected) {
        target.focus({ preventScroll: true });
        /* A plain wrapper takes no keys: hand them to the control it holds, outside the closing box. */
        const now = document.activeElement;
        if (
          (now === document.body || (el !== null && el.contains(now))) &&
          holder instanceof HTMLElement &&
          holder.isConnected &&
          target !== holder &&
          target.contains(holder) &&
          !(el !== null && el.contains(holder))
        )
          holder.focus({ preventScroll: true });
      }
    };
  }, [open, box, inertBackground]);
}

/** Tab and Shift+Tab stay inside `box`: past its last stop comes its first, and with no stop at all Tab is taken and held. A Tab with Ctrl, Alt or Meta is the host's and leaves the box alone. */
export function cycleTab(e: KeyboardEvent<HTMLElement>, box: HTMLElement): void {
  /* One claim decides it here: not a plain or Shift-only Tab, already prevented, or fired mid-composition. */
  if (
    e.key !== "Tab" ||
    e.ctrlKey ||
    e.altKey ||
    e.metaKey ||
    e.defaultPrevented ||
    isComposingKey(e.nativeEvent ?? e)
  )
    return;
  const stops = reachable(box);
  if (!stops.length) {
    e.preventDefault();
    return;
  }
  const active = box.ownerDocument.activeElement as HTMLElement | null;
  let at = stops.indexOf(active as HTMLElement);
  /* A stop in the ordinary sense has an index of its own; a control inside the box that is not one of them
     (the reading scroller, for one) moves the walk on from the first stop after it in the page's order. */
  let following = false;
  if (at < 0 && active && active !== box && box.contains(active)) {
    const past = stops.findIndex(
      (stop) => (active.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    );
    following = past >= 0;
    at = past < 0 ? stops.length : past;
  }
  let to: number;
  if (following) {
    to = e.shiftKey ? (at - 1 + stops.length) % stops.length : at;
  } else if (e.shiftKey) {
    to = at <= 0 || at >= stops.length ? stops.length - 1 : at - 1;
  } else {
    to = at >= stops.length - 1 ? 0 : at + 1;
  }
  const stop = stops[to]!;
  /* A letter's frame between two ordinary stops: on the approach side the browser walks into it
     itself, link by link — no claim, no focus here. Elsewhere (no neighbour, wrong side) it is
     just another stop. */
  const between =
    stop instanceof HTMLIFrameElement &&
    to > 0 &&
    to < stops.length - 1 &&
    !(stops[to - 1] instanceof HTMLIFrameElement) &&
    !(stops[to + 1] instanceof HTMLIFrameElement) &&
    active !== null &&
    box.contains(active);
  if (
    between &&
    (e.shiftKey
      ? (stop.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      : (stop.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_PRECEDING) !== 0)
  )
    return;
  e.preventDefault();
  stop.focus();
}
