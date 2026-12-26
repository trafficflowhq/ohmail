/**
 * What every overlay owes the keyboard: the keys go into it as it opens, stay in it while it is
 * open, and go back to what opened it. A modal part takes them on every device; a menu or a phone
 * sheet leaves them where they are when a finger is used.
 */
import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";

const CAN_FOCUS =
  ':is(a[href],button,input,textarea,select,[tabindex]):not(:disabled,input[type="hidden"]),details > summary:first-of-type';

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
    const returnTo = how.current.anchor;
    const back = returnTo?.() ?? document.activeElement;
    const el = box.current;
    const stays = how.current.notOnTouch && el && onTouch(el);
    if (el && !stays) (how.current.first(el) ?? el).focus({ preventScroll: true });
    const release = el && inertBackground ? holdBackground(el) : undefined;
    return () => {
      release?.();
      const target = how.current.resolveReturn?.() ?? (back?.isConnected ? back : returnTo?.());
      if (target instanceof HTMLElement && target.isConnected) target.focus({ preventScroll: true });
    };
  }, [open, box, inertBackground]);
}

/** Tab and Shift+Tab stay inside `box`: past its last stop comes its first, and with no stop at all Tab is taken and held. */
export function cycleTab(e: KeyboardEvent<HTMLElement>, box: HTMLElement): void {
  if (e.key !== "Tab") return;
  const stops = reachable(box);
  if (!stops.length) {
    e.preventDefault();
    return;
  }
  const at = stops.indexOf(document.activeElement as HTMLElement);
  const to = e.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : at === stops.length - 1 ? 0 : at + 1;
  e.preventDefault();
  stops[to]!.focus();
}
