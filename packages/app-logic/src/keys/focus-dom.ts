const TABBABLE = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]",
  '[contenteditable="true"]',
].join(", ");

export function showing(el: HTMLElement): boolean {
  if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  return !style || (style.display !== "none" && style.visibility !== "hidden");
}

export function tabbables(root: HTMLElement): HTMLElement[] {
  // `:disabled` applies the fieldset and legend semantics too, whatever the tabindex says.
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (el) => el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[inert]") && showing(el),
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
