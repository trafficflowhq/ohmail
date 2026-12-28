/**
 * THE ENGINE'S PAGE MENU STAYS SHUT IN THIS WINDOW. A right-click that no ohmail menu answered opens nothing:
 * WebKit's page menu (Back, Forward, Stop, Reload) belongs to a browser, and Reload here reloads the app and can lose
 * what is not saved yet. Text fields and text the person selected keep the system menu with Copy and Paste. A link
 * gets ohmail's own menu instead of the engine's (Copy link address, Open link), and so does a picture with a web
 * address (Copy image address): `LinkMenu.tsx`. A browser tab is not this window and keeps its menu.
 *
 * Armed on the document in the bubble phase, so every menu of the app's own has already taken its click.
 *
 * A LETTER'S OWN FRAME runs no script, so a right-click in it never reaches this document. The shell shuts the
 * engine's menu there and hands over the point (`letter_menu.rs`), and {@link openLetterMenu} opens the menu the page
 * opens beside the letter. WebKit cannot tell the shell which document was clicked, so the page says whether its own
 * holds selected text: a right-click on that text keeps the system's Copy.
 */
import {
  externalTargetOf,
  isAppsOwnNavigation,
  mailtoTargetOf,
} from "@ohmail/app-logic/session/open-external";
import {
  forgetContextPress,
  isComposingKey,
  noteContextPress,
  ownSelectionOnPress,
  TEXT_FIELDS,
  type Point,
} from "@ohmail/ui/base";
import { cssPoint } from "@ohmail/ui/viewport";
import { LETTER_FRAME, letterHoldsSelection } from "@ohmail/app/reader";
import { reportPageSelection } from "./native.js";

/** What a link's or a picture's menu offers: the link to copy and follow, the picture's web address to copy. */
export interface LinkMenuAsk {
  readonly at: Point;
  /** Followed by a click on it, so a press from the menu takes the path and the checks a click takes. */
  readonly link: { readonly anchor: HTMLElement; readonly address: string } | null;
  readonly image: string | null;
  /** A letter's own frame no surface of the page answered for: Copy and Select all for its text. */
  readonly letter?: HTMLIFrameElement | null;
}

/* Inputs a person types into. A switch, a choice or a button drawn as an input has no Copy or Paste to keep. */
const NOT_TEXT = new Set(["checkbox", "radio", "range", "file", "color", "button", "submit", "reset", "image", "hidden"]);

function inTextField(target: EventTarget | null): boolean {
  const field = target instanceof Element ? target.closest(TEXT_FIELDS) : null;
  if (field === null) return false;
  return !(field instanceof HTMLInputElement && NOT_TEXT.has(field.type));
}

/** A picture's web address. A picture the app fetched for a letter (`/img?mid=…&u=…`) has it in its query. */
function imageAddressOf(img: HTMLImageElement): string | null {
  const base = img.ownerDocument.baseURI;
  let url: URL;
  try {
    url = new URL(img.getAttribute("src") ?? "", base);
  } catch {
    return null;
  }
  if (url.pathname.endsWith("/img") && url.searchParams.has("mid")) {
    return externalTargetOf(url.searchParams.get("u") ?? "");
  }
  return isAppsOwnNavigation(url.href, base) ? null : externalTargetOf(url.href);
}

/** An element of this document or of a letter's frame, whose elements are another window's. */
const isElement = (target: EventTarget | null): target is Element =>
  (target as Partial<Node> | null)?.nodeType === 1;

/** The link and the picture under a right-click, where either has an address a person can use. */
export function linkMenuOf(target: EventTarget | null): Omit<LinkMenuAsk, "at"> | null {
  if (!isElement(target)) return null;
  const anchor = target.closest<HTMLElement>("a[href], area[href]");
  const href = anchor?.getAttribute("href") ?? "";
  const base = target.ownerDocument.baseURI;
  /* The app's own places (an in-page jump, a route of this window) are no address to copy or to open elsewhere. */
  const own = href.startsWith("#") || isAppsOwnNavigation(href, base);
  const address = anchor && !own ? (externalTargetOf(href, base) ?? mailtoTargetOf(href)) : null;
  const img = target.closest("img");
  const image = img ? imageAddressOf(img) : null;
  if (address === null && image === null) return null;
  return { link: anchor && address !== null ? { anchor, address } : null, image };
}

let asked: ((menu: LinkMenuAsk) => void) | null = null;

/** The menu that answers a link's or a picture's right-click; the one mounted (`LinkMenu.tsx`) takes it. */
export function onLinkMenu(open: (menu: LinkMenuAsk) => void): () => void {
  asked = open;
  return () => {
    if (asked === open) asked = null;
  };
}

/** The right-clicks this file hands to the surface around a letter, which its own listener leaves alone. */
const relayed = new WeakSet<Event>();

export function shutEnginePageMenu(
  doc: Document = document,
  holdsSelection: (held: boolean) => void = reportPageSelection,
): () => void {
  /* The element under the pointer is the surface: macOS WebKit picks a word in it before the menu event. */
  const pressed = (event: MouseEvent): void =>
    noteContextPress({ button: event.button, ctrlKey: event.ctrlKey, currentTarget: event.target });
  const menu = (event: MouseEvent): void => {
    if (relayed.has(event)) return;
    if (event.defaultPrevented || inTextField(event.target)) {
      forgetContextPress(event.target);
      return;
    }
    if (ownSelectionOnPress({ target: event.target, currentTarget: event.target })) return;
    event.preventDefault();
    const found = linkMenuOf(event.target);
    if (found !== null) asked?.({ at: cssPoint(event), ...found });
  };
  // WebKitGTK takes the clipboard even for an empty Copy. The Edit item sends the same keystroke.
  // The letter focus watcher gets first chance in capture, including after focus returns to the page.
  // On the view, not the document: the app's key registry hears the copy on the document first.
  const copy = (event: KeyboardEvent): void => {
    if (
      event.defaultPrevented ||
      isComposingKey(event) ||
      !event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      event.key?.toLowerCase() !== "c"
    )
      return;
    const field = doc.activeElement;
    // Email and number fields can have a selection without exposing its bounds. A switch, a choice or a slider has none.
    if (field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement && inTextField(field))) {
      if (field.selectionStart === null || field.selectionStart !== field.selectionEnd) return;
    }
    if (doc.getSelection()?.isCollapsed ?? true) event.preventDefault();
  };
  /* Said once when armed too, so a page the shell reloaded does not leave the last page's word standing. */
  let held: boolean | null = null;
  const selection = (): void => {
    const now = !(doc.getSelection()?.isCollapsed ?? true);
    if (now === held) return;
    held = now;
    holdsSelection(now);
  };
  selection();
  doc.defaultView?.addEventListener("keydown", copy);
  doc.addEventListener("mousedown", pressed, true);
  doc.addEventListener("contextmenu", menu);
  doc.addEventListener("selectionchange", selection);
  return () => {
    doc.defaultView?.removeEventListener("keydown", copy);
    doc.removeEventListener("mousedown", pressed, true);
    doc.removeEventListener("contextmenu", menu);
    doc.removeEventListener("selectionchange", selection);
  };
}

const isLetter = (el: Element | null | undefined): el is HTMLIFrameElement =>
  el instanceof HTMLIFrameElement && el.matches(LETTER_FRAME);

/** The innermost element a document marks hovered. */
function hoveredIn(doc: Document): Element | null {
  try {
    const all = doc.querySelectorAll(":hover");
    return all[all.length - 1] ?? null;
  } catch {
    return null;
  }
}

/** The letter under the point (for the menu key, the letter holding the focus), what in it is there, and where the
 * menu opens. A point that misses every letter falls back to the focused or hovered one, at its element. */
export function letterUnder(
  doc: Document,
  at: Point | null,
): { frame: HTMLIFrameElement; target: Element | null; point: Point } | null {
  const hit = at !== null && typeof doc.elementFromPoint === "function" ? doc.elementFromPoint(at.x, at.y) : null;
  /* For the menu key (no point) only the focus picks the letter and its target: selected text keeps Copy, and a
     hover the pointer rests on offers no menu over a letter that holds no focus. */
  const frame =
    at === null
      ? (isLetter(doc.activeElement) ? doc.activeElement : null)
      : [hit, doc.activeElement, hoveredIn(doc)?.closest(LETTER_FRAME)].find(isLetter);
  const inner = frame?.contentDocument;
  if (!frame || !inner) return null;
  const box = frame.getBoundingClientRect();
  if (at !== null && at.x >= box.left && at.x <= box.right && at.y >= box.top && at.y <= box.bottom) {
    const pick = typeof inner.elementFromPoint === "function" ? inner.elementFromPoint(at.x - box.left, at.y - box.top) : null;
    return { frame, target: pick, point: at };
  }
  const focused = inner.activeElement !== inner.body ? inner.activeElement : null;
  const target = at === null ? focused : (focused ?? hoveredIn(inner));
  const r = target?.getBoundingClientRect();
  return { frame, target, point: r ? { x: box.left + r.left, y: box.top + r.bottom } : { x: box.left, y: box.top } };
}

/**
 * Does the press land on the letter's selected text? The keyboard press (no point) has only the held selection;
 * a pointer subtracts the frame box (as {@link letterUnder} does) and matches the half-open bounds of the
 * selection's nonempty client rectangles. A range without geometry never matches the pointer.
 */
function selectionAtPress(frame: HTMLIFrameElement, at: Point | null): boolean {
  if (!letterHoldsSelection(frame)) return false;
  if (at === null) return true;
  const inner = frame.contentDocument;
  const selection = inner ? inner.getSelection() : null;
  if (!selection) return false;
  const box = frame.getBoundingClientRect();
  const x = at.x - box.left;
  const y = at.y - box.top;
  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i);
    /* A range without geometry (older engines) gives the pointer no match to take. */
    const rects = typeof range.getClientRects === "function" ? range.getClientRects() : [];
    for (let j = 0; j < rects.length; j += 1) {
      const rect = rects[j];
      if (rect.width > 0 && rect.height > 0 && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) {
        return true;
      }
    }
  }
  return false;
}

/**
 * THE MENU OVER A LETTER, where the shell shut the engine's (`onLetterMenu`). A link or a picture in the letter gets the
 * menu a link or a picture gets in the page, unless the press sits on the letter's selected text. Anything else is
 * offered to the surface around the letter as its own right-click there, so the reader opens its letter menu (with
 * Copy and Select all for the letter); where no surface answers, the letter gets Copy and Select all.
 */
export function openLetterMenu(doc: Document, at: Point | null): void {
  const found = letterUnder(doc, at);
  const View = doc.defaultView;
  if (found === null || View === null) return;
  const { frame, target, point } = found;
  // A selection under the press wins over the link: the letter keeps its Copy and Select all, as the page's own text does.
  const link = selectionAtPress(frame, at) ? null : linkMenuOf(target);
  if (link !== null) {
    asked?.({ at: point, ...link });
    return;
  }
  const ask = new View.MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
    clientX: point.x,
    clientY: point.y,
  });
  relayed.add(ask);
  if (!frame.dispatchEvent(ask)) return;
  asked?.({ at: point, link: null, image: null, letter: frame });
}
