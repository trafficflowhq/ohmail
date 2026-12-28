/**
 * THE TIP: what a press does, said beside the control while the pointer rests on it or the keys stand on it.
 *
 * A button or a link that shows a sign alone gets one from the name it already carries (`aria-label`), without
 * asking. A control asks for other words with `data-tip`: its name with what it acts on, why it rests, a name in
 * full; with an empty `data-tip` it asks for none, as a row's own circle does. A control with a key
 * (`aria-keyshortcuts`) gets its name and that key. The name stays on the control for a
 * screen reader: the tip is drawn for the eye and said to nobody, so no control carries a `title` for it and the
 * system draws none of its own. It never repeats what stands on the control in full: a button with its word shows
 * none, a sign alone does, and so does a name that is cut.
 *
 * It is short: one to three words on one line (`brief`). Of the words a control offers, its `data-tip` part by part and
 * then its name, the first short ones stand; a sentence is for a screen reader and is never drawn. A name that is cut
 * on its control stands in full, whatever its length.
 *
 * One layer and one set of listeners for the whole window, whatever the number of controls, and nothing is drawn
 * before the first tip. It comes after a short rest, a frame after leaving a neighbour whose tip stood, and goes on
 * leaving, on a press, on a key and when what holds its control scrolls. The keys bring it only while they walk the
 * controls (Tab, the arrows): focus that the app hands on or gives back brings none. Under a finger there is none.
 */
import { cssRect, cssViewport, uiZoom } from "../ui-zoom.js";
import { placeTip, type Box, type TipSide } from "./tip-place.js";
import "./tip.css";

export { placeTip } from "./tip-place.js";
export type { TipSide } from "./tip-place.js";

/** How long the pointer or the keys rest on a control before its tip stands. */
export const TIP_REST_MS = 320;
/** How long after a tip went the next one still comes at once. */
const WARM_MS = 400;
/** How often a standing tip looks whether its control is still there and still says the same. */
const WATCH_MS = 250;
/** A neighbour's tip comes a frame later: a menu that the same move of the pointer opens is seen first. */
const FRAME_MS = 16;
/** How much taller than its box a text is before a line of it counts as cut off. */
const CUT_LINE = 8;

/** What is pressed and may show a sign alone: its name is its tip. */
const NAMED = ':is(button, a[href], [role="button"])[aria-label]';
const ASKS = `[data-tip], ${NAMED}`;
/** What a tip should not lie on where another side is free: the things beside its control that are pressed. */
const PRESSED = 'button, a[href], [role="button"]';
/** How far apart a place is tried for a neighbour under it: nearer than the smallest button is wide. */
const NEIGHBOUR = 20;
const NEIGHBOUR_WIDE = 240;
const ROW = '.oh-row, [role="row"], [role="listitem"]';
const TIPPED = `${ASKS}, [aria-keyshortcuts]`;
const FIELDS = "input, textarea, select, [contenteditable]";
const NOT_WORDS = "kbd, .oh-key, .oh-vh, [hidden]";
const TOUCH_ONLY = "(pointer: coarse) and (hover: none)";

type KeyPrinter = (control: HTMLElement) => string;
let printKey: KeyPrinter | undefined;

/**
 * The app prints a control's key from `aria-keyshortcuts`, with the platform's own modifier. Without it a tip
 * shows the key the control was handed as printed (`data-shortcut-hint`), and none where it was handed none.
 */
export function tipKeys(printer: KeyPrinter | undefined): void {
  printKey = printer;
}

function drawn(el: Element, view: Window): boolean {
  if (el.getClientRects().length === 0) return false;
  const style = view.getComputedStyle(el);
  return style.visibility !== "hidden" && style.opacity !== "0";
}

/** Whether the words a text stands in are cut by a box between it and its control. */
function cut(from: Element, control: Element, view: Window): boolean {
  for (let el: Element | null = from; el; el = el === control ? null : el.parentElement) {
    if (el.clientWidth === 0) continue;
    /* A line cut at its end, or lines held to a number: a letter's tail under a tight line is neither. */
    const wide = el.scrollWidth > el.clientWidth + 1;
    const tall = el.scrollHeight > el.clientHeight + CUT_LINE;
    if (!wide && !tall) continue;
    const style = view.getComputedStyle(el);
    if ((wide && style.overflowX !== "visible") || (tall && style.overflowY !== "visible")) return true;
  }
  return false;
}

/** The words that stand on a control: what is drawn of its text, without its keys. */
function wordsOn(control: HTMLElement, view: Window): { text: string; cut: boolean }[] {
  const texts = control.ownerDocument.createTreeWalker(control, 4 /* NodeFilter.SHOW_TEXT */);
  const found: { text: string; cut: boolean }[] = [];
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const text = node.textContent?.trim();
    const el = node.parentElement;
    if (!text || !el) continue;
    const apart = el.closest(NOT_WORDS);
    if ((apart && control.contains(apart)) || !drawn(el, view)) continue;
    found.push({ text, cut: cut(el, control, view) });
  }
  return found;
}

/** Whether a control draws a sign: an icon or a picture, the mark of a button that is pressed for what it shows. */
const showsSign = (control: HTMLElement, view: Window) =>
  [...control.querySelectorAll("svg, img")].some((sign) => drawn(sign, view));

/** Few enough for a tip. Numbers and signs are no words: a day with its time is two or three. */
const brief = (words: string) => words.split(/\s+/).filter((word) => /\p{L}/u.test(word)).length <= 3;

const squash = (words: string) => words.replaceAll(" ", "");

/** A control that opened what it opens says nothing more: its menu or its card stands there. */
const standsOpen = (control: Element) =>
  control.hasAttribute("aria-haspopup") && control.getAttribute("aria-expanded") === "true";

/** What a control's tip says, or nothing where the control already shows all of it. */
function saying(control: HTMLElement, view: Window): { words: string; key: string } | null {
  const hint = control.dataset.shortcutHint ?? "";
  const printed = hint || (control.hasAttribute("aria-keyshortcuts") ? (printKey?.(control) ?? "") : "");
  const key =
    printed && [...control.querySelectorAll(".oh-key, kbd")].some((cap) => drawn(cap, view)) ? "" : printed;
  if (control.dataset.tip === "") return null;
  /* The key is drawn as a key, never written out among the words. */
  const parts = (control.dataset.tip ?? "")
    .split(" · ")
    .map((part) => part.trim())
    .filter((part) => part && part !== hint && (!printed || squash(part) !== squash(printed)));
  const on = wordsOn(control, view);
  const whole = on.map((part) => part.text).join(" ");
  const asked = parts.join(" · ");
  const words =
    asked === whole || on.some((part) => part.text === asked) || brief(asked)
      ? asked
      : (parts.find(brief) ?? "");
  if (!words) {
    /* No short words asked for: its name with its key, or its name alone where it shows a sign and no word (a control
       that asked with a sentence is one that needs a tip, sign or not). */
    if (!key && (on.length > 0 || !control.matches(NAMED) || !(asked || showsSign(control, view))))
      return null;
    const names = [
      control.getAttribute("aria-label"),
      control.querySelector(".oh-menu-word")?.textContent,
      whole,
    ]
      .flatMap((name) => [name?.trim() ?? "", name?.split(" · ")[0]!.trim() ?? ""])
      .filter(Boolean);
    const name = names.find(brief) ?? names[0];
    return name ? { words: name, key } : null;
  }
  if (!key) {
    if (on.some((part) => part.text === words && !part.cut)) return null;
    if (whole === words && !on.some((part) => part.cut)) return null;
  }
  return { words, key };
}

function keysAreOn(el: Element): boolean {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
}

/** The one layer of a window, made when its first tip comes: the words, and the key as a key. */
function makeLayer(doc: Document): HTMLDivElement {
  const layer = doc.createElement("div");
  layer.className = "oh-tip";
  layer.setAttribute("aria-hidden", "true");
  const words = doc.createElement("span");
  words.className = "oh-tip-words";
  const key = doc.createElement("kbd");
  key.className = "oh-key oh-tip-key";
  key.setAttribute("data-shown", "");
  layer.append(words, key);
  return layer;
}

/** Writes a tip into the layer and stands it beside its control. `at` is the pointer's place along the control. */
function stand(
  layer: HTMLDivElement,
  control: HTMLElement,
  rect: Box,
  say: { words: string; key: string },
  warm: boolean,
  at: number | null,
): void {
  const view = control.ownerDocument.defaultView!;
  /* Last in the page each time: over a layer of the same height that joined the page after it. */
  const page = control.ownerDocument.body;
  if (layer.parentNode !== page || layer.nextElementSibling) page.append(layer);
  const [words, key] = layer.children as unknown as [HTMLElement, HTMLElement];
  words.textContent = say.words;
  key.textContent = say.key;
  key.hidden = !say.key;
  layer.toggleAttribute("data-keyed", Boolean(say.key));
  layer.toggleAttribute("data-warm", warm);
  layer.setAttribute("data-on", "");
  const prefer = view.getComputedStyle(control).getPropertyValue("--oh-tip-side").trim() as TipSide | "";
  const size = { width: layer.offsetWidth, height: layer.offsetHeight };
  /* A place lies on a neighbour where something that is pressed is what the pointer would hit along it. */
  const zoom = uiZoom(page.ownerDocument);
  const hits = typeof page.ownerDocument.elementFromPoint === "function";
  const taken = (place: Box): Box | null => {
    if (!hits) return null;
    for (const y of [place.top + 2, place.top + place.height / 2, place.bottom - 2])
      for (let at = place.left + 2; at < place.right - 2 + NEIGHBOUR; at += NEIGHBOUR) {
        const x = Math.min(at, place.right - 2);
        const other = page.ownerDocument.elementFromPoint(x * zoom, y * zoom)?.closest(PRESSED);
        if (!other || other === control || other.contains(control) || control.contains(other)) continue;
        /* A row of a list is pressed too, and is no neighbour: it is wide and says itself all along. */
        const box = cssRect(other);
        if (box.width <= NEIGHBOUR_WIDE || !other.closest(ROW)) return box;
      }
    return null;
  };
  const place = placeTip(rect, size, cssViewport(view), prefer || "above", at, taken);
  layer.style.left = `${place.left}px`;
  layer.style.top = `${place.top}px`;
  layer.setAttribute("data-side", place.side);
}

/** Whether a control still stands for a tip: there, not opened, not under a layer that took over, not out of sight. */
function standsFor(control: HTMLElement): boolean {
  if (!control.isConnected || standsOpen(control) || control.closest("[hidden], [inert]")) return false;
  /* In-place hiding (a visibility transition) keeps the box, so the computed style must say it. */
  return control.ownerDocument.defaultView?.getComputedStyle(control).visibility !== "hidden";
}

/** Whether a control still stands where its tip was put: there, not moved, not opened, not hidden. */
function unmoved(control: HTMLElement, was: { top: number; left: number }): boolean {
  if (!standsFor(control)) return false;
  const rect = cssRect(control);
  return Math.abs(rect.top - was.top) <= 1 && Math.abs(rect.left - was.left) <= 1;
}

const tipped = (target: EventTarget | null | undefined) =>
  target && "closest" in target ? (target as Element).closest<HTMLElement>(TIPPED) : null;

/** A control the keys came to that asks for a tip: never a field, and never where only a finger points. */
function asksByKeys(target: EventTarget | null, touchOnly: MediaQueryList | null): HTMLElement | null {
  const control = target as HTMLElement | null;
  if (!control || typeof control.matches !== "function" || touchOnly?.matches) return null;
  return control.matches(ASKS) && !control.matches(FIELDS) && keysAreOn(control) ? control : null;
}

/** One ear for each of these events of the window, until `signal`. */
function listen(
  view: Window,
  signal: AbortSignal,
  events: string,
  heard: (event: never) => void,
  capture = true,
): void {
  for (const event of events.split(" "))
    view.addEventListener(event, heard as EventListener, { capture, passive: true, signal });
}

const ARMED = Symbol.for("ohmail.tips");

/**
 * Listens in one window for the controls that ask for a tip. A window is armed once: arming it again takes the
 * earlier listeners away first. Returns the way to disarm it.
 */
export function armTips(view: Window): () => void {
  const windows = view as unknown as Record<symbol, (() => void) | undefined>;
  windows[ARMED]?.();
  const doc = view.document;
  const touchOnly = typeof view.matchMedia === "function" ? view.matchMedia(TOUCH_ONLY) : null;
  let layer: HTMLDivElement | null = null;
  /** The control whose tip stands, and where it stood when the tip came. */
  let shown: { control: HTMLElement; top: number; left: number } | null = null;
  /** The control the pointer or the keys rest on, whose tip is still to come. */
  let waiting: HTMLElement | null = null;
  /** The control with a tip that the pointer is on. */
  let over: HTMLElement | null = null;
  let by: "pointer" | "keys" = "pointer";
  /** The last key walked the controls: only then does focus ask for a tip. */
  let walking = false;
  let timer = 0;
  let watch = 0;
  let went = Number.NEGATIVE_INFINITY;
  let pointerAt: number | null = null;

  const hide = (warm: boolean) => {
    view.clearTimeout(timer);
    waiting = null;
    if (!shown) return;
    shown = null;
    view.clearInterval(watch);
    layer?.removeAttribute("data-on");
    went = warm ? Date.now() : Number.NEGATIVE_INFINITY;
  };
  const show = (control: HTMLElement, warm: boolean) => {
    waiting = null;
    if (!standsFor(control)) return;
    const say = saying(control, view);
    const rect = cssRect(control);
    if (!say || (rect.width === 0 && rect.height === 0)) return;
    const tip = (layer ??= makeLayer(doc));
    const at = by === "pointer" ? pointerAt : null;
    stand(tip, control, rect, say, warm, at);
    const stood = { control, top: rect.top, left: rect.left };
    shown = stood;
    let said = say;
    watch = view.setInterval(() => {
      if (shown !== stood) return;
      const now = unmoved(control, stood) ? saying(control, view) : null;
      if (!now) hide(false);
      else if (now.words !== said.words || now.key !== said.key)
        stand(tip, control, cssRect(control), (said = now), true, at);
    }, WATCH_MS);
  };
  /** The pointer or the keys came to rest on a control, or left the one they were on. */
  const rest = (control: HTMLElement | null) => {
    if (control !== null && control === (shown?.control ?? waiting)) return;
    const warm = shown !== null || Date.now() - went < WARM_MS;
    hide(true);
    if (!control) return;
    waiting = control;
    timer = view.setTimeout(() => show(control, warm), warm ? FRAME_MS : TIP_REST_MS);
  };
  const pointer = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    const next = tipped(event.type === "pointerout" ? event.relatedTarget : event.target);
    /* Not while a button of the mouse is held and something is dragged across; but what the pointer left meanwhile it
       comes to anew. */
    if (event.buttons) {
      if (next !== over) over = null;
      return;
    }
    pointerAt = event.clientX / uiZoom(doc);
    if (next === over) return;
    over = next;
    by = "pointer";
    rest(next);
  };
  const focusIn = (event: FocusEvent) => {
    const control = walking ? asksByKeys(event.target, touchOnly) : null;
    if (!control) return;
    by = "keys";
    rest(control);
  };
  const focusOut = () => {
    if (by === "keys") hide(true);
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === "Shift") return;
    /* Walking the controls with the keys keeps the tips coming; every other key acts, and the tip is gone. An autofill names no key. */
    walking = event.key === "Tab" || event.key?.startsWith("Arrow") === true;
    hide(walking);
  };
  /* A press, a drag, another size, another window: the tip is gone, and a press ends the walk of the keys. */
  const gone = (event: Event) => {
    if (event.type === "pointerdown" || event.type === "pagehide") walking = false;
    if (event.type === "blur" || event.type === "pagehide") over = null;
    hide(false);
  };
  /* What scrolls takes the control with it; a list that scrolls elsewhere in the window leaves the tip alone. */
  const scrolled = (event: Event) => {
    const control = shown?.control ?? waiting;
    const moved = event.target as Node | null;
    if (control && moved && typeof moved.contains === "function" && moved.contains(control)) hide(false);
  };

  const listeners = new AbortController();
  const on = listeners.signal;
  listen(view, on, "pointerover pointerout", pointer);
  listen(view, on, "pointerdown dragstart", gone);
  listen(view, on, "resize blur pagehide", gone, false);
  listen(view, on, "keydown", key);
  listen(view, on, "focusin", focusIn);
  listen(view, on, "focusout", focusOut);
  listen(view, on, "scroll", scrolled);
  const stop = () => {
    listeners.abort();
    hide(false);
    layer?.remove();
    layer = null;
    if (windows[ARMED] === stop) delete windows[ARMED];
  };
  windows[ARMED] = stop;
  return stop;
}

/* The window a part is drawn in is armed with it: no app, door or page mounts anything for its tips. */
if (typeof window !== "undefined" && typeof window.addEventListener === "function") armTips(window);
