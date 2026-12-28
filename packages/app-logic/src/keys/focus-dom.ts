const TABBABLE = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  // A folded section's first summary is its keyboard entry: the fold opens with it.
  "details > summary:first-of-type",
  "[tabindex]",
  '[contenteditable="true"]',
].join(", ");

/* Only the element itself: what `filter` gets to ask, since filter hands over an index too. */
function selfShown(el: HTMLElement): boolean {
  if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  return !style || (style.display !== "none" && style.visibility !== "hidden");
}

/* Unary, so an Array.filter cannot hand it an index: a pane whose section the css hides by width
   is no more on screen than one carrying `hidden` itself. */
export function showing(el: HTMLElement): boolean {
  return selfShown(el) && containerShown(el, el.ownerDocument.documentElement);
}

/* A display:none container hides its descendants however they are styled themselves.
   `cache` remembers each ancestor's answer for one scan: a shared container is asked about
   again and again for every candidate below it, and the css does not change mid-scan. */
function containerShown(el: HTMLElement, root: HTMLElement, cache?: Map<HTMLElement, boolean>): boolean {
  const view = el.ownerDocument.defaultView;
  for (let node: HTMLElement | null = el.parentElement; node; node = node.parentElement) {
    let hidden = cache?.get(node);
    if (hidden === undefined) {
      hidden = view?.getComputedStyle(node).display === "none";
      if (cache) cache.set(node, hidden);
    }
    if (hidden) return false;
    /* A closed fold admits only its first summary; the fields inside stay out. */
    if (node.matches("details:not([open])")) {
      const fold = node.querySelector<HTMLElement>(":scope > summary:first-of-type");
      if (!fold?.contains(el)) return false;
    }
    if (node === root) return true;
  }
  return true;
}

export function tabbables(root: HTMLElement): HTMLElement[] {
  // `:disabled` applies the fieldset and legend semantics too, whatever the tabindex says.
  // A control under a hidden or display:none container is skipped as well: in a browser the
  // focus on it fails and the entry would fall through to the root, past the marked action.
  if (!containerShown(root, root.ownerDocument.documentElement)) return [];
  const cache = new Map<HTMLElement, boolean>();
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (el) => el.tabIndex >= 0 && !el.matches(":disabled") && selfShown(el) && containerShown(el, root, cache),
  );
}

/* An app focus move never scrolls: a scroll it caused would read as the person's in the reader. */
export function tryFocus(el: HTMLElement | null | undefined): boolean {
  if (!el || !el.isConnected) return false;
  el.focus({ preventScroll: true });
  return el.ownerDocument.activeElement === el;
}

/** A control a person types or chooses in — it outranks a surface's declared entry. */
const FIELD = 'input:not([type="button"]):not([type="submit"]), select, textarea, [contenteditable="true"]';

/**
 * Into a surface: its first control, else the surface itself. A surface may name the control ↵
 * belongs to (`data-focus-entry`), and with no field before it focus lands there: a setup step
 * whose body had no control landed on its first one, "Start over", while "Open ohmail" wore the
 * ↵ badge, so ↵ started setup over.
 */
export function enterInto(root: HTMLElement, atRoot = false): boolean {
  if (!atRoot) {
    const stops = tabbables(root);
    const entry = stops.findIndex((el) => el.hasAttribute("data-focus-entry"));
    const field = stops.findIndex((el) => el.matches(FIELD));
    if (entry >= 0 && (field < 0 || field > entry) && tryFocus(stops[entry])) return true;
    if (tryFocus(stops[0])) return true;
  }
  if (!root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
  return tryFocus(root);
}

export function pressTargetOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(TABBABLE) : null;
}
