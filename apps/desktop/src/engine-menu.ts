/**
 * THE ENGINE'S PAGE MENU STAYS SHUT IN THIS WINDOW. A right-click that no ohmail menu answered opens nothing:
 * WebKit's page menu (Back, Forward, Stop, Reload) belongs to a browser, and Reload here reloads the app and can lose
 * what is not saved yet. Text fields and text the person selected keep the system menu with Copy and Paste. A link
 * gets ohmail's own menu instead of the engine's (Copy link address, Open link), and so does a picture with a web
 * address (Copy image address): `LinkMenu.tsx`. A browser tab is not this window and keeps its menu.
 *
 * Armed on the document in the bubble phase, so every menu of the app's own has already taken its click.
 */
import {
  externalTargetOf,
  isAppsOwnNavigation,
  mailtoTargetOf,
} from "@ohmail/app-logic/session/open-external";
import {
  forgetContextPress,
  noteContextPress,
  ownSelectionOnPress,
  TEXT_FIELDS,
  type Point,
} from "@ohmail/ui/base";
import { cssPoint } from "@ohmail/ui/viewport";

/** What a link's or a picture's menu offers: the link to copy and follow, the picture's web address to copy. */
export interface LinkMenuAsk {
  readonly at: Point;
  /** Followed by a click on it, so a press from the menu takes the path and the checks a click takes. */
  readonly link: { readonly anchor: HTMLElement; readonly address: string } | null;
  readonly image: string | null;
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

/** The link and the picture under a right-click, where either has an address a person can use. */
export function linkMenuOf(target: EventTarget | null): Omit<LinkMenuAsk, "at"> | null {
  if (!(target instanceof Element)) return null;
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

export function shutEnginePageMenu(doc: Document = document): () => void {
  /* The element under the pointer is the surface: macOS WebKit picks a word in it before the menu event. */
  const pressed = (event: MouseEvent): void =>
    noteContextPress({ button: event.button, ctrlKey: event.ctrlKey, currentTarget: event.target });
  const menu = (event: MouseEvent): void => {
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
  const copy = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || !event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key.toLowerCase() !== "c") return;
    const field = doc.activeElement;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      // Email and number fields can have a selection without exposing its bounds.
      if (field.selectionStart === null || field.selectionStart !== field.selectionEnd) return;
    }
    if (doc.getSelection()?.isCollapsed ?? true) event.preventDefault();
  };
  doc.addEventListener("keydown", copy);
  doc.addEventListener("mousedown", pressed, true);
  doc.addEventListener("contextmenu", menu);
  return () => {
    doc.removeEventListener("keydown", copy);
    doc.removeEventListener("mousedown", pressed, true);
    doc.removeEventListener("contextmenu", menu);
  };
}
