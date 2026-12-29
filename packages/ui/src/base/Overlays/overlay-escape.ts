/**
 * THE ONE LIST OF OPEN LAYERS: everything that lies over the page and is no place of its own. The kit's overlays
 * count themselves; a part drawn outside the kit (a file's preview, the chosen letters) counts itself with
 * `useOpenLayer`. The phone's Back, the browser's Back and Escape all close the newest first.
 *
 * Escape closes the topmost open overlay of the kit (a dialog, a menu, a card, an ask, a sheet), once,
 * wherever the keys are. A key anywhere else, the page under it or
 * nowhere (as when the control that had the keys turned disabled while it works), is heard by the one
 * listener kept here on the document while anything is open: in the capture phase, before the page.
 * A fresh key inside an open overlay is heard by that overlay's box, which keeps it
 * from the page underneath and asks its own fields first; a repeat of a held key is kept here instead.
 */
import { useLayoutEffect, useRef, type RefObject } from "react";
import { isComposingKey } from "./composing-key.js";

interface Open {
  /** The kit's box, whose Escape is heard here; null: the layer has its own key binding for Escape. */
  box: RefObject<HTMLElement | null> | null;
  close: () => void;
}

/** What is open, the newest last. */
const opened: Open[] = [];
const watchers = new Set<() => void>();

/** How many layers are open. */
export const openLayers = (): number => opened.length;

/** Told whenever a layer opens or closes. */
export function watchLayers(changed: () => void): () => void {
  watchers.add(changed);
  return () => {
    watchers.delete(changed);
  };
}

/** Closes the newest layers until `left` stand. */
export function closeLayers(left: number): void {
  for (const it of opened.slice(left).reverse()) it.close();
}

/** True when something already took the key: a field cancelled it, or a composition ends with it. */
export function overlayKeyTaken(event: KeyboardEvent): boolean {
  return event.defaultPrevented || isComposingKey(event);
}

function outside(event: KeyboardEvent): void {
  // A key a field already cancelled, or the input method's Escape (code 229), ends nothing here.
  if (event.key !== "Escape" || overlayKeyTaken(event) || !opened.at(-1)?.box) return;
  const at = event.target instanceof Node ? event.target : null;
  // A fresh key inside the top box reaches that box; a key in a lower box is outside. A repeat never reaches it.
  const top = opened.at(-1)?.box?.current;
  if (at && !event.repeat && top?.contains(at)) return;
  event.preventDefault();
  event.stopPropagation();
  // A held key acts once: repeats still keep the key from the page, but never close a second layer.
  if (!event.repeat) closeTopmost();
}

/** Closes the newest open overlay: what its box calls on Escape, whichever box has the keys. */
export function closeTopmost(): void {
  opened.at(-1)?.close();
}

/**
 * The system's Back: closes the newest open overlay and answers whether one was open. Where it answers yes,
 * Back is spent on it and the host goes nowhere.
 */
export function closeTopOverlay(): boolean {
  if (!opened.length) return false;
  closeTopmost();
  return true;
}

/** Counts `box` among the open layers while `open` is true; Escape from outside every box closes the newest. */
export function useOverlayEscape(
  open: boolean,
  box: RefObject<HTMLElement | null>,
  onClose: () => void,
): void {
  useLayer(open, box, onClose);
}

/** Counts a part drawn outside the kit among the open layers while `open`; its Escape stays its own binding. */
export function useOpenLayer(open: boolean, onClose: () => void): void {
  useLayer(open, null, onClose);
}

function useLayer(open: boolean, box: Open["box"], onClose: () => void): void {
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });
  useLayoutEffect(() => {
    if (!open) return;
    const it: Open = { box, close: () => close.current() };
    // A child counts itself before its parent panel, so a panel over counted boxes slots in beneath them.
    const panel = box?.current;
    let at = opened.length;
    if (panel) {
      const nested = opened.findIndex((o) => {
        const node = o.box?.current;
        return !!node && node !== panel && panel.contains(node);
      });
      if (nested >= 0) at = nested;
    }
    opened.splice(at, 0, it);
    if (opened.length === 1) document.addEventListener("keydown", outside, true);
    for (const changed of watchers) changed();
    return () => {
      opened.splice(opened.indexOf(it), 1);
      if (!opened.length) document.removeEventListener("keydown", outside, true);
      for (const changed of watchers) changed();
    };
  }, [open, box]);
}
