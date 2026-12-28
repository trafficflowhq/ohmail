/** The app document handles clicks synchronously. Script-free letters use the same
 * destination policy when built, then the browser's native new-window action. */
import { pressCall } from "./call-link.js";
import { isMailto, parseMailto, type MailtoDraft } from "@trafficflow/core/mailto";

export function externalTargetOf(href: string, base?: string): string | null {
  const raw = href.trim();
  if (raw === "") return null;
  let url: URL;
  try {
    url = /^https?:/i.test(raw) ? new URL(raw) : new URL(raw, base);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (
    [
      "tauri.localhost",
      "ipc.localhost",
      "asset.localhost",
      "attachment-preview.localhost",
      "appassets.androidplatform.net",
    ].includes(url.hostname)
  )
    return null;
  // `href`, not the input: the browser's own serialisation is what the shell's gate is written
  // against, and it percent-encodes every character that gate refuses.
  return url.href;
}

/** Match the raw scheme as the composer does. Preserve escapes for its single decoding pass. */
export function mailtoTargetOf(href: string, base?: string): string | null {
  void base; // A mailto is always absolute.
  const raw = href.trim();
  // Case-insensitive because a scheme is, and on the RAW value so that the string this
  // function approved is byte-for-byte the string its caller hands to `parseMailto`, whose own
  // scheme test this is.
  if (!isMailto(raw)) return null;
  return raw;
}

/**
 * Whether this link is the client's own navigation — its scheme and host, not its "origin". On macOS the app
 * document is served from `tauri://localhost`, and `tauri:` is not a special scheme, so its WHATWG origin is
 * OPAQUE and serialises to `"null"` — as does every opaque origin, so an `.origin === .origin` test answers YES
 * for `mailto:`, `cid:`, `javascript:`, `data:` and `file:` (measured, not reasoned). Those clicks were left to
 * the webview on macOS while every test passed (jsdom has a real http origin). "Reject opaque origins" is the
 * obvious repair and wrong: the app's OWN routes are opaque on macOS too — the app would stop routing. Scheme
 * AND host answers the real question on all three platforms: `tauri:`+`localhost` matches itself and nothing
 * else, and on Windows/Linux (`http://tauri.localhost`) it is exactly the origin comparison it replaces.
 */
export function isAppsOwnNavigation(href: string, base: string): boolean {
  try {
    const target = new URL(href, base);
    const here = new URL(base);
    return target.protocol === here.protocol && target.host === here.host;
  } catch {
    return false;
  }
}

/** Native shells confirm marked links themselves. A web tab uses the reader's warning page. */
let enabled = false;

/** Called by the desktop and phone shells before the first letter renders. */
export function enableExternalLinks(): void {
  enabled = true;
}

/** Whether {@link interceptLinkClicks} will do anything. Read by the suite. */
export function externalLinksEnabled(): boolean {
  return enabled;
}

/** The desktop gate owns the sink before any app frame has mounted. */
let mailtoSink: ((raw: string) => void) | null = null;

/** Point the `mailto:` arm at a compose form, or pass `null` to take it away. */
export function setMailtoSink(sink: ((raw: string) => void) | null): void {
  mailtoSink = sink;
}

/**
 * Ask the webview for a new window on this address, synchronously, inside the person's click. The
 * shell answers every such request with no window; a link it opens goes to the person's browser,
 * and one it refuses comes back as its `link:refused` event, which the gate says on screen. So
 * nothing here waits for an answer, and `noopener` leaves the page no handle on anything.
 */
export function openInBrowser(win: Window, href: string): void {
  const url = externalTargetOf(href);
  if (url) win.open(url, "_blank", "noopener,noreferrer");
}

/**
 * Whether this element sits in an editable region (the composer's body, any contenteditable):
 * the nearest `contenteditable` ancestor decides, as the platform's own inheritance does.
 */
function insideEditable(el: Element): boolean {
  const host = el.closest("[contenteditable]");
  return host !== null && host.getAttribute("contenteditable")?.toLowerCase() !== "false";
}

/** Documents already carrying the listener, so a second install is not a second handler. */
const installed = new WeakSet<Document>();

interface InterceptOptions {
  trustSameOrigin: boolean;
  write?: (draft: MailtoDraft) => void;
}

/** A web frame supplies Write for its lifetime. The desktop registers its own sink at startup. */
export function interceptLinkClicks(doc: Document, opts: InterceptOptions): () => void {
  if (!enabled && !opts.write) return () => {};
  if (installed.has(doc)) return () => {};
  installed.add(doc);
  if (opts.write) writers.set(doc, opts.write);

  const onClick = (ev: Event): void => {
    const mouse = ev as MouseEvent;
    // A handled click, or one of the secondary buttons the platform answers itself.
    if (ev.defaultPrevented) return;
    if (typeof mouse.button === "number" && mouse.button !== 0) return;

    const from = ev.target as Element | null;
    const anchor = from?.closest?.("a[href], area[href]");
    if (!anchor) return;
    // Plain presses place the caret. A modified press follows the draft's link.
    const editing = insideEditable(anchor);
    if (editing && !mouse.metaKey && !mouse.ctrlKey) {
      ev.preventDefault();
      return;
    }

    const href = anchor.getAttribute("href") ?? "";
    // An in-page jump is this document's own business in either document.
    if (href.startsWith("#")) return;

    const base = doc.baseURI;

    if (!editing && opts.trustSameOrigin && isAppsOwnNavigation(href, base)) return;
    // File saves and the reader's local warning page keep their own browser actions.
    if (
      opts.write &&
      href.startsWith("blob:") &&
      (anchor.hasAttribute("download") || anchor.hasAttribute("data-ohmail-ask"))
    )
      return;
    // The number the person reads is the phone's own to call: its browser or its shell asks before it dials.
    if (opts.write && /^tel:/i.test(href) && pressCall(anchor)) return;
    ev.preventDefault();
    const target = externalTargetOf(href, base);
    if (target !== null) {
      openInBrowser(window, target);
      return;
    }
    writeMailto(doc, href);
  };

  doc.addEventListener("click", onClick, true);
  return () => {
    doc.removeEventListener("click", onClick, true);
    installed.delete(doc);
    writers.delete(doc);
  };
}

const writers = new WeakMap<Document, (draft: MailtoDraft) => void>();

/** The app document owns Write, including when the press came from a letter. */
export function writeMailto(doc: Document, href: string): void {
  const raw = mailtoTargetOf(href);
  if (!raw) return;
  const write = writers.get(doc);
  if (!write) {
    mailtoSink?.(raw);
    return;
  }
  const draft = parseMailto(raw);
  if (draft) write(draft);
}

/** Sentence punctuation, ASCII, full-width and Arabic, plus a word break, that ends a destination in prose. */
const PROSE_PUNCTUATION = ".,;:!?．，；：！？。、…،؛؟\u200B";

/** Opening marks paired with the closer that ends them; a URL may sit inside one of these. */
const QUOTE_PAIRS: ReadonlyArray<[string, string]> = [
  ["'", "'"],
  ["„", "“"],
  ["‘", "’"],
  ["‚", "‘"],
  ["“", "”"],
  ["«", "»"],
  ["»", "«"],
  ["‹", "›"],
  ["›", "‹"],
  ["「", "」"],
  ["『", "』"],
  ["【", "】"],
  ["〈", "〉"],
  ["《", "》"],
];

/** Bracket openers with the closer that ends them; a path may sit inside one of these pairs. */
const BRACKET_PAIRS: ReadonlyMap<string, string> = new Map([
  ["(", ")"],
  ["（", "）"],
  ["[", "]"],
  ["{", "}"],
  ["［", "］"],
  ["｛", "｝"],
]);

const BRACKET_CLOSERS: ReadonlySet<string> = new Set(BRACKET_PAIRS.values());

/** Peel sentence punctuation from prose while retaining balanced delimiters in paths and hosts. */
export function proseDestination(raw: string, before?: string): string {
  const excess = new Map<string, number>();
  for (const char of raw) {
    const closer = BRACKET_PAIRS.get(char);
    if (closer !== undefined) excess.set(closer, (excess.get(closer) ?? 0) - 1);
    else if (BRACKET_CLOSERS.has(char)) excess.set(char, (excess.get(char) ?? 0) + 1);
  }
  let end = raw.length;
  // Only when `before` is an opener: peel its own closer, at most once.
  const pair = QUOTE_PAIRS.find(([opener]) => opener === before);
  let quoted: string | null = pair ? pair[1] : null;
  while (end) {
    const char = raw[end - 1]!;
    const extra = excess.get(char) ?? 0;
    if (extra > 0) excess.set(char, extra - 1);
    else if (quoted !== null && char === quoted) quoted = null;
    else if (!PROSE_PUNCTUATION.includes(char)) break;
    end--;
  }
  return raw.slice(0, end);
}
