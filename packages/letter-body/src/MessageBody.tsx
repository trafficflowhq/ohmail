"use client";

/**
 * The mail renderer: the html part, sanitized, in a frame that cannot phone home. Two jobs:
 * DOMPurify decides what the document SAYS (no script, handler, form, frame, `javascript:`,
 * `<base>`, `<meta refresh>`, remote reference); the sandboxed `<iframe srcdoc>` with its own
 * CSP decides what the browser MAY DO — never allow-scripts/forms/top-navigation
 * (`allow-same-origin` is safe only without scripts). Remote content is not requested: every
 * remote reference is removed pre-build, `default-src 'none'` covers the rest. Text rewrites
 * only BEFORE the sanitizer; remote images ride `GET /img` only; `cid:` images are this message's
 * own bytes — the object URL this window minted for the part (`blob:`), or a `data:` URI.
 */

import { cssRect, type CssRect } from "@ohmail/app-logic/geometry";
import DOMPurify from "dompurify";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { BODY_PAGE_CHARS, useOptionalTheme, type TagHueName } from "@ohmail/ui/body-parts";
import { decodeUnreservedEscapes } from "@trafficflow/core/url-escapes";
import {
  anchorFor,
  BodyText,
  COPY as BODY_TEXT_COPY,
  HistoryToggle,
  OwnEnd,
  inlineImageAdmitted,
  isAttribution,
  MAX_QUOTE_DEPTH,
  NO_OWN_IMAGES,
  type BodyNode,
  IMAGE_PLACEHOLDER_PX,
  type InlineNode,
  type ListNode,
  type QuoteNode,
  type RichParagraphNode,
  type TableCellNode,
  type TableRowNode,
} from "./BodyText";
import { mailOriginalKey, usePersistedIdSet } from "@ohmail/app-logic/storage/persisted-ui";
import { flushRenderedLinks, linkHref, useRenderedLinks } from "./rendered-links";
import { externalLinksEnabled, mailtoTargetOf, writeMailto } from "@ohmail/app-logic/session/open-external";
import "./message-body.css";
import "./message-body-sheet.css";
import { bodyFormatLocale } from "./words";
import { COPY } from "./body-copy";
import { ASK_ATTR, armAsks, askPage, linkWarningHref, LinkWarningPathContext, type AskCopy } from "./link-ask";
import { IDN_TLDS } from "./idn-tlds";
import { CAPTION_KEY, type BlockNotice, type NoticeKind } from "./BlockNotice";
import { treeWithin } from "@ohmail/client-engine/html-tree-budget";
import { displayPictures, SCREEN_PICTURES } from "./display-pictures";
import { DEFERRED_SHEET_ATTR, DEFERRED_SRC_ATTR, DEFERRED_STYLE_ATTR, PARK_FLAT_ATTR, deferCss, proxiedImages, type ResolveImage } from "./proxied-images";
import { drawsNoWords, hiddenByOwnStyle, withoutFiller } from "@ohmail/client-engine";
import {
  QUOTED_HISTORY_LIMITS, isForwardSubject, quotedDomTree, quotedHistoryVerdictOfHtml, type QuotedDomNode, type QuotedHint, type QuotedVerdict,
  letterBand, letterMediaAt, letterPaperOf, parseCssColor, type LetterBody, type LetterBreak, type LetterFrame, type LetterPaper, type Rgb,
} from "@ohmail/client-engine/letter-layout";
import { scrollProgrammatically } from "@ohmail/app-logic/session/programmatic-scroll";
import { useEngineOrNull } from "@ohmail/app-logic/engine";
import { cachedMailPreview, mailDocCacheFor, type MailDocCache, type MailDocInputs } from "./mail-doc-cache";
import { foldSanitized, type SanitizedFold } from "./quoted-fold";
import { fitNarrow, unfit } from "./narrow-fit";
import { fitDarkPaint, releaseDarkPaint } from "./dark-paint";
import { armLetterFocus, holdLetterFocusWatch } from "./letter-focus";

export { COPY };

/** The ask page's sentences in the active language (`link-ask.ts`). */
function askCopy(): AskCopy {
  return {
    lang: bodyFormatLocale(),
    title: COPY.linkAskTitle,
    elsewhere: COPY.linkAskElsewhere,
    goes: COPY.linkAskGoes,
    open: COPY.linkAskOpen,
    stay: COPY.linkAskStay,
  };
}

/** The ask page for one address, in the active language: what a marked prose link opens on the web. */
const proseAskPage = (url: string): string => askPage(url, askCopy());


// ── the allow-lists ────────────────────────────────────────────────────────────────────

/**
 * The tags a mail may use. An allow-list, so a tag nobody has thought about is absent by default. `style` is the
 * interesting one — a stylesheet that cannot leave its document is what makes a newsletter look like a newsletter;
 * its TEXT is still rewritten ({@link neutraliseCss}) so it cannot name a remote url — BEFORE this list is applied,
 * never after: the mutation-XSS rule stated on {@link sanitizeMailHtml}. Everything a mail client's bug reports are
 * made of is absent by omission: `script`, `iframe`, `form`, `object`, `embed`, `base`, `link`, `meta`, `svg`, `math`
 * and the rest. A `FORBID_TAGS` list stood here and was deleted because it could not be watched: emptying it left the
 * suite GREEN — an allow-list already refuses everything it does not name, so the pair read as belt-and-braces and
 * behaved as neither.
 */

/**
 * One list, one deletion point: `test/message-body.test.ts` mutates by ADDING `iframe`, `form` and `object` to this
 * array, and that goes red.
 */
const ALLOWED_TAGS = [
  "a", "abbr", "acronym", "address", "area", "article", "aside", "b", "bdi", "bdo", "big",
  "blockquote", "br", "caption", "center", "cite", "code", "col", "colgroup", "data", "dd",
  "del", "details", "dfn", "div", "dl", "dt", "em", "figcaption", "figure", "font", "footer",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "i", "img", "ins", "kbd",
  "label", "legend", "li", "main", "map", "mark", "nav", "ol", "p", "pre", "q", "rp", "rt",
  "ruby", "s", "samp", "section", "small", "span", "strike", "strong", "style", "sub",
  "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "time", "tr", "tt", "u",
  "ul", "var", "wbr",
];

/**
 * The four attributes whose value NAMES A RESOURCE. Kept apart from the rest because
 * DOMPurify's URI check applies to every attribute it is not told to exempt — see
 * {@link PRESENTATION_ATTR}.
 */
const URL_ATTR = ["href", "src", "srcset", "background"];

/**
 * The presentational vocabulary bulk mail is actually written in. No `on*` in it. THESE MUST BE DECLARED URI-SAFE,
 * AND FINDING THAT OUT COST AN EXPERIMENT: DOMPurify runs `ALLOWED_URI_REGEXP` against the value of EVERY attribute
 * except the ones in its `URI_SAFE_ATTRIBUTES` set (`alt`, `class`, `id`, `style`, `title`, `role`, …). With {@link
 * SAFE_HREF} as that regexp — which is strict, and deliberately so — `width="100%"`, `align="center"`,
 * `bgcolor="#fff"` and `cellpadding="0"` all FAIL it and are stripped. Measured against dompurify 3.4.13: `<table
 * width="100%" align="center" cellpadding="0">` came back as `<table>`, and every fixed-width mail collapsed to a
 * single unstyled column while every security assertion stayed green.
 */

/**
 * That is the failure shape this repo keeps naming — a change that is correct about safety and silently wrong about
 * the product — so it is written down here rather than left as a list somebody has to re-derive.
 */
const PRESENTATION_ATTR = [
  "alt", "title", "width", "height", "align", "valign", "border", "cellpadding",
  "cellspacing", "bgcolor", "style", "class", "id", "colspan", "rowspan", "dir", "lang",
  "type", "start", "value", "size", "color", "face", "abbr", "headers", "scope", "span",
  "role", "aria-label", "aria-hidden", "datetime",
];

const ALLOWED_ATTR = [...URL_ATTR, ...PRESENTATION_ATTR];

/**
 * THE URI GATE — ONE CONSTANT, ENFORCED TWICE, DELETABLE IN ONE PLACE. It is handed to DOMPurify as
 * `ALLOWED_URI_REGEXP` (which strips a failing `href` before this file ever sees the node) AND read again in the hook
 * (which is what decides that a link with no usable href becomes visible-but-inert rather than silently unclickable).
 * That is deliberately NOT two guards. `BodyText`'s header states the rule this follows: "two overlapping guards read
 * as belt-and-braces and behave as neither — deleting one leaves the test green, so neither one is ever proven to do
 * anything". Here there is one value. Widen it to `/./` and BOTH enforcement points open at once, which is exactly
 * the mutation `test/message-body.test.ts` performs to prove the gate is load-bearing. `cid:` is admitted because it
 * names a part of this very message and cannot leave the machine.
 */

/**
 * `data:` is NOT: a `data:text/html` href navigates to attacker markup, and every legitimate use of `data:` in mail
 * is an image, which is a `src` and handled as one.
 */
const SAFE_HREF = /^(?:https?:|mailto:|tel:|cid:)/i;

/** A scheme that fetches over the network. What "remote" means everywhere in this file. */
const REMOTE_URL = /^https?:\/\//i;

/** An `<img src>` naming a part of this very message. Resolved from the message's own bytes. */
const CID_URL = /^cid:/i;

/**
 * The only url schemes a stylesheet may name, and it is a POSITIVE list on purpose. {@link SAFE_HREF} is the positive
 * list DOMPurify applies to `href`/`src`/`background`; the CSS path gets neither check — `style` is in DOMPurify's
 * own `URI_SAFE_ATTRIBUTES` and a `<style>` element is TEXT — so the only url policy there is {@link neutraliseCss}.
 * Its final branch asked "is this remote?" and kept everything else verbatim, a different question from the one its
 * comment answered: a RELATIVE url is not `https?://` and is not inert either.
 */

/**
 * What that admitted once the reader loads images: a srcdoc document has no `<base>`, so it resolves against the
 * EMBEDDER — `url(/api/…)` became a cookie-bearing `https://ohmail.app/api/…` GET (the sandbox keeps
 * `allow-same-origin`), `url(//host/x)` a remote fetch past both the proxy and the counter — unbounded,
 * authenticated, and absent from the blocked list the reader sees.
 */

/**
 * That ending is now closed at the policy as well: `img-src` names the proxy's own path rather
 * than `'self'` ({@link proxyImgSource}), so the same payload against a reverted version of
 * this branch fetches nothing. This branch still keeps the COUNT honest, which the policy
 * cannot — a refusal the reader is never told about is a blocked-content bar saying zero while
 * the browser refuses five. So the question is now "is this inert?": `data:` carries its own
 * bytes and `cid:` names a part of this very message; both fetch nothing. Everything else —
 * relative, protocol-relative, a fragment, an unknown scheme — becomes `none`, and the
 * counter-case in `test/message-body.test.ts` stops this degenerating into "delete every url".
 */
const INERT_CSS_URL = /^(?:data:|cid:)/i;

/**
 * The shapes a resolved embedded image may take: a base64 `data:` URI of one of the four raster
 * types (`INLINE_IMAGE_MIME`), or a `blob:` URL that is one of this message's own map values
 * ({@link inlineImageAdmitted}). Enforced at the write into the document, not only at the mint:
 * the map arrives through a prop, and "the engine is the only caller" is a fact about today's
 * wiring, not a property of this function. A value of any other shape — `javascript:`,
 * `data:text/html`, `data:image/svg+xml`, a preview-scheme URL — reads as absent and the image
 * stays blanked; `test/message-body-cid-images.test.tsx` hands this a hostile map and watches.
 * ONE gate, HOMED in `BodyText` (the prose sink) and imported here — see its docblock there.
 */
export { INLINE_IMAGE_SRC } from "./BodyText";

/** The message's own embedded-picture URLs: the values of its `cid:` map, or none. */
function ownImagesOf(map: ReadonlyMap<string, string> | null | undefined): ReadonlySet<string> {
  return map && map.size > 0 ? new Set(map.values()) : NO_OWN_IMAGES;
}

/** The Content-ID an `<img src="cid:…">` names — brackets and the scheme stripped — or null. */
function cidOfSrc(src: string): string | null {
  const raw = src.slice(4).trim().replace(/^</, "").replace(/>$/, "").trim();
  return raw === "" ? null : raw;
}

/** A 1×1 fully-transparent GIF. Stands in for every blocked image, including the beacon. */
const BLANK_GIF =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

// ── what was blocked ───────────────────────────────────────────────────────────────────

export interface BlockedAsset {
  /** The url the sender asked us to fetch. Never fetched; carried so consent can. */
  url: string;
  /** Its host, lowercased — what a reader is shown, and "" if it does not parse. */
  host: string;
  /** Where it was named: an image, a CSS `url()`, or an element's `background` attribute. */
  via: "img" | "css" | "attr" | "srcset";
  /**
   * A beacon rather than a picture, decided from the evidence a beacon carries in the message
   * itself — declared 1×1/0×0 dimensions or a beacon url — never from a host list or a size.
   * The flag DOES block: a pixel is never fetched, not even after "Show images", while the
   * account's tracking-pixel switch stands, so a false positive costs a picture (the switch is
   * how such a picture still loads). That cost is why the rule admits no weaker signal.
   */
  pixel: boolean;
}

/**
 * A url shaped like an open-tracking beacon: a beacon word in its PATH (`/wf/open?u=…`,
 * `/pixel.gif`) or a per-recipient key in its query (`?uid=…`) — never its host, never a size:
 * `p.png?w=120` is a sized picture. The twin of `@ohmail/client-engine`'s `BEACON_PATH`, the
 * rule's home; `test/mail-render-rules-parity.test.ts` holds the literals equal. Every call site
 * tests the url with unreserved escapes decoded (`decodeUnreservedEscapes`), so `/%6fpen` is `/open`.
 */
const BEACON_PATH =
  /^[^?#]*[^/?#]\/(?:wf\/open|open|track|tracking|beacon|pixel|spy|imp|impression)(?:[./?#]|$)|[?&](?:mid|eid|uid|rid|recipient|subscriber)\b/i;

/** The host of a url, lowercased, or "" when it will not parse. */
export function hostOfUrl(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

/** A CSS/HTML length that is 1 or 0 — `"1"`, `"1px"`, `"0"`. `null` when it is not a number. */
function tinyDimension(v: string | null): boolean {
  if (!v?.trim()) return false; // an empty size says nothing, and Number("") is 0
  const n = Number(v.trim().replace(/px$/i, ""));
  return Number.isFinite(n) && n <= 1;
}

/** True when an `<img>` DECLARES itself invisible — the classic beacon shape. */
function declaresPixel(el: Element): boolean {
  if (tinyDimension(el.getAttribute("width")) && tinyDimension(el.getAttribute("height"))) return true;
  const style = el.getAttribute("style") ?? "";
  const w = /(?:^|;)\s*width\s*:\s*([^;!]+)/i.exec(style);
  const h = /(?:^|;)\s*height\s*:\s*([^;!]+)/i.exec(style);
  return tinyDimension(w?.[1] ?? null) && tinyDimension(h?.[1] ?? null);
}

// ── CSS ────────────────────────────────────────────────────────────────────────────────

/**
 * What replaces a cut rule, and why it is not the empty string: one pass over a stylesheet has
 * to be a fixed point, and an empty replacement is what stops it being one — deleting `@import
 * q;` from `@im@import q;port"https://…";` leaves an `@import` the pass has already walked past
 * (measured: the sheet was requested). `;` makes the arithmetic impossible and is correct CSS
 * in every position. A claim about CSS tokens, not markup — the sanitizer re-parses this text
 * afterwards. The watched claim is idempotency: `neutraliseCss(neutraliseCss(x)) ===
 * neutraliseCss(x)`; `test/message-body-mutation-xss.test.ts` mutates this constant to `""` to
 * prove it.
 */
const CUT = ";";

/**
 * A character an identifier may continue with. `@import` is only `@import` when the at-rule
 * NAME ends there — `@imports` and `@import\75 rl` are different rules and must not be cut.
 * Non-ASCII is an ident character in CSS, hence the `\u0080-` range rather than `[a-z0-9_-]`.
 */
function continuesIdent(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) || // 0-9
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    code === 0x2d || // -
    code === 0x5f || // _
    code === 0x5c || // \  an escape continues the identifier
    code >= 0x80
  );
}

/**
 * The three token starts this file understands, found in one forward scan. A token FINDER, not
 * a matcher: the regexp it replaced (`/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi`) was quadratic on
 * input with no `)` — measured 125 KB → 6.1 s, 500 KB → 95.3 s, synchronously inside `useMemo`
 * on the main thread, and a 500 KB marketing email is ordinary. This pattern has no
 * backtracking quantifier; every terminator is found with `indexOf` from a forward-only
 * position, so the pass is linear. An unterminated token ends the scan; the remainder is copied
 * verbatim — a token the browser will not parse either.
 */
const CSS_TOKEN = /@import|(?:-webkit-)?image-set\(|url\(|\\(?:[0-9a-fA-F]{1,6}(?:\r\n|[ \t\n\r\f])?|[^\n\r\f])/gi;

/**
 * The name of a function can be escaped too — for a while only the argument was. `\75 rl(…)` and
 * `\69 mage-set("…")` are `url` and `image-set` to the CSS tokenizer, and a relative `\75
 * rl(/api/…)` in a srcdoc document (no `<base>`) resolves against the embedder — an authenticated
 * same-origin GET the old `img-src data: 'self'` permitted ({@link proxyImgSource} narrowed that).
 * So the scan also stops on an ESCAPE and reads the identifier it sits in — anchored on the
 * backslash and bounded by {@link ESCAPED_NAME_MAX} (the longest relevant name,
 * `-webkit-image-set`, fully escaped is 136 chars), because an unbounded identifier walk from every
 * position is the quadratic this tokenizer exists to end.
 */
const ESCAPED_NAME_MAX = 160;

/** Is this the hex of a CSS escape? */
function isHexDigit(code: number): boolean {
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
}

/**
 * The identifier an escape at `at` belongs to, and where it ends. `name` is
 * the raw text; the caller decodes it. Nothing read here is ever emitted,
 * so a wrong reading can cost a picture and can never manufacture a url
 * ({@link decodeCssEscapes}'s rule). The forward walk consumes ESCAPE
 * SEQUENCES, not merely identifier characters — the space in `\75 rl`
 * terminates the escape and belongs to it, so a naive walk read the name
 * as `\75` and concluded it was not a function. Both directions are capped
 * by {@link ESCAPED_NAME_MAX}, so the walk is O(1) per backslash.
 */
function escapedIdentAt(css: string, at: number): { start: number; name: string; end: number } {
  let start = at;
  const back = Math.max(0, at - ESCAPED_NAME_MAX);
  while (start > back && continuesIdent(css.charCodeAt(start - 1))) start--;

  let i = at;
  const limit = Math.min(css.length, start + ESCAPED_NAME_MAX);
  while (i < limit) {
    const code = css.charCodeAt(i);
    if (code === 0x5c) {
      i++;
      let hex = 0;
      while (i < limit && hex < 6 && isHexDigit(css.charCodeAt(i))) {
        i++;
        hex++;
      }
      if (hex > 0) {
        // ONE optional whitespace terminates a hex escape and is part of it (CSS Syntax §4.3.7);
        // CRLF is one.
        const w = css.charCodeAt(i);
        if (w === 0x0d && css.charCodeAt(i + 1) === 0x0a) i += 2;
        else if (w === 0x20 || w === 0x09 || w === 0x0a || w === 0x0d || w === 0x0c) i++;
      } else if (i < limit) {
        i++; // `\X` — one literal character
      }
      continue;
    }
    if (!continuesIdent(code)) break;
    i++;
  }
  return { start, name: css.slice(start, i), end: i };
}

/**
 * `\70` is `p`. `url(htt\70 s://evil.example/x)` is `https://` to the CSS tokenizer and is
 * fetched; it is not `https://` to a regexp reading the raw text, which is how that shape
 * reached the network and was still counted as zero blocked.
 *
 * Decoding is used ONLY to decide whether a token is remote. Nothing decoded is ever emitted,
 * so a decoding this gets wrong can cost a picture and can never manufacture a url.
 */
function decodeCssEscapes(raw: string): string {
  if (!raw.includes("\\")) return raw;
  return raw.replace(
    /\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\r\f])?|([^\n\r\f]))/g,
    (_m, hex: string | undefined, literal: string | undefined) => {
      if (hex === undefined) return literal ?? "";
      const cp = Number.parseInt(hex, 16);
      if (!Number.isFinite(cp) || cp === 0 || cp > 0x10ffff) return "\uFFFD";
      try {
        return String.fromCodePoint(cp);
      } catch {
        return "\uFFFD";
      }
    },
  );
}

/** A url this file emits into CSS, with the two characters that could leave the string gone. */
function cssString(value: string): string {
  return value.replace(/[\\"]/g, "\\$&").replace(/[\n\r\f]/g, "");
}

/**
 * The `)` that closes the `(` we just consumed, or -1. Quote-aware, single forward pass. A string
 * is walked as {@link endOfAtRule} walks one: an escaped quote does not end it.
 */
function closingParen(css: string, from: number): number {
  let depth = 1;
  for (let i = from; i < css.length; i++) {
    const c = css[i];
    // A COMMENT IS NOT SYNTAX. CSS strips comments before it parses, so a `)` inside one closes
    // nothing — and reading it as the close truncated the token here: `image-set(/* ) */ "/api/x")`
    // ended at the comment, the body scanned was an unterminated comment with no candidates, the
    // vacuous `every(inert)` kept the prefix, and the real bare-string candidate sat in the text
    // the scan resumed into, where no token start matches a bare string. A live reference, kept
    // and uncounted, from one comment.
    if (c === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      if (close === -1) return -1; // runs to EOF, so the function never closes
      i = close + 1;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < css.length) {
        const d = css[j];
        if (d === "\\") { j += 2; continue; }
        if (d === c || d === "\n" || d === "\r" || d === "\f") break;
        j++;
      }
      i = j;
    } else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return -1;
}

/**
 * Where an `@import` actually ends — the first `;` CSS would read as one.
 * `indexOf(";")` was not that: a semicolon inside the import's quoted URL
 * is string data, and cutting there removed the opening quote and left the
 * remainder as live CSS — the rewrite MANUFACTURED a working
 * `background:url(/api/x)` that had not existed in the message, and broke
 * idempotency (a second pass removed what the first created). Strings and
 * comments are skipped by the same rules as everywhere else; an at-rule
 * with no terminator runs to EOF (CSS Syntax §5.4.2).
 */
function endOfAtRule(css: string, from: number): number {
  for (let i = from; i < css.length; i++) {
    const c = css[i];
    if (c === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      if (close === -1) return -1;
      i = close + 1;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < css.length) {
        const d = css[j];
        if (d === "\\") { j += 2; continue; }
        if (d === c || d === "\n" || d === "\r" || d === "\f") break;
        j++;
      }
      i = j;
    } else if (c === ";") return i;
  }
  return -1;
}

/** The body of a `url(` token and the index just past its `)`, or null when it never closes. */
function readUrlToken(css: string, from: number): { raw: string; end: number } | null {
  let i = from;
  while (i < css.length && css.charCodeAt(i) <= 0x20) i++;
  const quote = css[i];
  if (quote === '"' || quote === "'") {
    const close = css.indexOf(quote, i + 1);
    if (close === -1) return null;
    const paren = css.indexOf(")", close + 1);
    if (paren === -1) return null;
    // An escaped newline inside a string is a continuation, removed (CSS Syntax §4.3.5).
    const raw = css.slice(i + 1, close).replace(/\\([\s\S])/g, (e, c: string) => (c === "\n" ? "" : e));
    return { raw, end: paren + 1 };
  }
  const paren = css.indexOf(")", i);
  if (paren === -1) return null;
  return { raw: css.slice(i, paren), end: paren + 1 };
}

/**
 * Walk a CSS value the way the tokenizer does — strings are strings, escapes are characters,
 * comments are nothing. Every `image-set` defect was a literal pattern asking a question CSS
 * reads differently: `/url\(/` missed `\75 rl(` (a live reference, uncounted); `/\btype\(/`
 * missed `\74 ype(` (a valid image deleted); decoding the whole body first turned `\22` payload
 * into a delimiter (another valid image deleted); `/\bvar\(/` missed `v\61 r(` and matched
 * `var(` inside a quoted SVG payload. A walk answers all four because the distinctions are
 * structural; decoding happens per token, on text known to be a name or a value. Linear: one
 * forward pass, no backtracking.
 */
interface CssValueScan {
  /** Every string literal and every `url()`/escaped-`url()` argument, decoded. */
  candidates: string[];
  /** Decoded names of the functions this value calls, at any depth. */
  functions: string[];
}

function scanCssValue(raw: string): CssValueScan {
  const candidates: string[] = [];
  const functions: string[] = [];
  /** Function names whose ARGUMENT is a MIME hint rather than a resource. */
  const HINT = new Set(["type", "format"]);
  let i = 0;
  let skipDepth = -1;
  let depth = 0;

  while (i < raw.length) {
    const c = raw[i]!;

    // A comment is nothing at all — not a string, not a name. `/* " */` used to set quote state.
    if (c === "/" && raw[i + 1] === "*") {
      const close = raw.indexOf("*/", i + 2);
      i = close === -1 ? raw.length : close + 2;
      continue;
    }

    // A STRING. Its escapes are characters in the value, so it is read raw here and decoded whole.
    if (c === '"' || c === "'") {
      let j = i + 1;
      let body = "";
      while (j < raw.length) {
        const d = raw[j]!;
        if (d === "\\") {
          // A BACKSLASH-NEWLINE IS A LINE CONTINUATION, not two characters of the value: CSS
          // removes it (Syntax §4.3.5), so a `data:` URI a formatter wrapped across two lines is
          // one candidate. Keeping the pair made it fail the `data:` test and deleted the image.
          const nl = raw[j + 1];
          if (nl === "\n" || nl === "\f") { j += 2; continue; }
          if (nl === "\r") { j += raw[j + 2] === "\n" ? 3 : 2; continue; }
          body += raw.slice(j, j + 2);
          j += 2;
          continue;
        }
        if (d === c || d === "\n" || d === "\r" || d === "\f") break;
        body += d;
        j++;
      }
      // Inside a MIME hint the string is a media type, never a resource.
      if (skipDepth === -1) candidates.push(decodeCssEscapes(body).trim());
      i = j < raw.length && raw[j] === c ? j + 1 : j;
      continue;
    }

    // A FUNCTION NAME — possibly written with escapes. `escapedIdentAt` reads one from any
    // position inside it, and an identifier start is the cheapest anchor.
    if (continuesIdent(raw.charCodeAt(i))) {
      const ident = escapedIdentAt(raw, i);
      const end = ident.start + ident.name.length;
      if (raw[end] === "(") {
        const name = decodeCssEscapes(ident.name).trim().toLowerCase();
        functions.push(name);
        depth++;
        if (HINT.has(name) && skipDepth === -1) skipDepth = depth;
        if (name === "url" || name === "-webkit-url") {
          // An UNQUOTED url argument runs to the `)`; a quoted one is handled by the string arm
          // on the next iteration.
          let j = end + 1;
          while (j < raw.length && raw.charCodeAt(j) <= 0x20) j++;
          if (raw[j] !== '"' && raw[j] !== "'") {
            const close = raw.indexOf(")", j);
            const stop = close === -1 ? raw.length : close;
            if (skipDepth === -1) candidates.push(decodeCssEscapes(raw.slice(j, stop)).trim());
            i = stop;
            continue;
          }
        }
        i = end + 1;
        continue;
      }
      i = Math.max(end, i + 1);
      continue;
    }

    if (c === "(") { depth++; i++; continue; }
    if (c === ")") {
      if (skipDepth !== -1 && depth === skipDepth) skipDepth = -1;
      depth--;
      i++;
      continue;
    }
    i++;
  }
  return { candidates: candidates.filter((u) => u.length > 0), functions };
}

/**
 * Every REMOTE url a token's body names, in any of the spellings that fetch: a `url()`, or a
 * bare string — which is how `image-set("https://…" 1x)` and `@import"https://…";` name one.
 */
function urlsIn(inner: string): string[] {
  return scanCssValue(inner).candidates;
}

/**
 * Does this token body name something not substituted until after we have decided? `var()`
 * resolves at computed-value time, so `image-set(var(--x) 1x)` presented an EMPTY candidate
 * list — `[].every(inert)` is true — and was kept verbatim while `--x: "/api/…"` survived on
 * its own; the pair fetched. A construct this scanner cannot normalise is dropped rather than
 * passed — the unterminated-token rule, applied to a value that arrives later. Asked of the
 * WALK, not the raw text: `v\61 r(` is a substitution a literal test missed, and `var(` inside
 * a quoted SVG data URL is payload a literal test deleted a legitimate image for.
 */
function defersSubstitution(inner: string): boolean {
  return scanCssValue(inner).functions.includes("var");
}

/** The subset of {@link urlsIn} that names a REMOTE host — what the reader's blocked list counts. */
function remoteUrlsIn(inner: string): string[] {
  return urlsIn(inner).filter((u) => REMOTE_URL.test(u));
}

/**
 * Take everything out of a stylesheet that names a network resource: `@import` outright, and every remote `url(…)` through
 * `onRemote`. Not the enforcement — the frame's `default-src 'none'` is what makes a remote url unfetchable, and it holds for
 * shapes this scanner does not know. This exists so the reader is not shown a broken box, so the bar can COUNT what the mail
 * tried, and so a consented background can point at the proxy. Three shapes it used to miss (`@import"…"`, `url(htt\70
 * s://…)`, `image-set("…" 1x)`) were each requested and refused by the CSP alone — the accounting said a thing had not
 * happened. `image-set()` collapses to `none`; `@import` is cut whole and reports through `onSheet`, not `onRemote` — no
 * consent story exists for a sender's stylesheet, and an unconsentable entry in `blocked` would make "Show images" lie. It is
 * still said ({@link COPY.sheetOne}): blocking silently is its own defect.
 */
export function neutraliseCss(
  css: string,
  onRemote: (url: string) => string | null,
  onSheet: (url: string) => void = () => {},
  /**
   * How a `url(cid:…)` in an inline STYLE ATTRIBUTE resolves to this message's own bytes, or
   * `undefined` for "keep it verbatim" — the sheets' behaviour, unchanged: a `<style>` element's
   * text is exactly what the mutation-XSS rule forbids substituting into, and a style-attribute
   * value is the one place the serializer quotes and escapes for us ({@link neutraliseStyleAttr}).
   * `null` from the callback keeps the reference verbatim (still inert — it fetches nothing).
   */
  onCid?: (cid: string) => string | null,
): string {
  if (css.length === 0) return css;
  // CSS reads CRLF, a lone CR and a form feed as one newline before it tokenizes (Syntax §3.3).
  css = css.replace(/\r\n?|\f/g, "\n");
  let out = "";
  let copied = 0;

  /**
   * Is this position inside a CSS string? — carried forward, never recomputed. Only the escape
   * branch asks: `content:"\\75 rl(/api/x)"` is a STRING whose visible text is `url(/api/x)` —
   * it names no resource, and the escape-aware branch, having no notion of quoting, rewrote a
   * piece of the sender's visible text into `none`. The three LITERAL branches deliberately
   * keep their behaviour, quoted or not: they are what the mutation-XSS guards are written
   * against, and narrowing them would be a security change smuggled behind a false-positive
   * fix. The cursor only moves forward; the pass stays linear.
   */
  let quote: '"' | "'" | null = null;
  let inComment = false;
  let quoteAt = 0;
  const advanceQuote = (to: number): void => {
    for (let i = quoteAt; i < to; i++) {
      const c = css[i];
      if (inComment) {
        if (c === "*" && css[i + 1] === "/") { inComment = false; i++; }
        continue;
      }
      if (quote !== null) {
        // An escape inside a string consumes the next character, so a `\"` does not close it.
        if (c === "\\") { i++; continue; }
        // A raw newline ends an unterminated string (CSS Syntax §4.3.5); the browser does the same.
        if (c === quote || c === "\n" || c === "\r" || c === "\f") quote = null;
      } else if (c === "/" && css[i + 1] === "*") {
        // A COMMENT IS NOT A STRING, and reading one as a string was a bypass rather than a
        // nuisance: `/* " */` left an unmatched quote open, so every escaped `url()` after it in
        // the sheet looked quoted to the branch below and was passed through untouched. One
        // character of sender-authored comment disabled the whole rule for the rest of the file.
        inComment = true;
        i++;
      } else if (c === "\\") {
        // AN ESCAPE OUTSIDE A STRING CONSUMES ITS NEXT CHARACTER TOO. Without this, `\"` in an
        // ordinary declaration — a legal escaped quote in an identifier or a value — opened a
        // string that nothing closed, and every escaped function name after it in the rule was
        // treated as quoted text and left alone. The same one-character disable as the comment
        // case above, reached a different way.
        i++;
      } else if (c === '"' || c === "'") {
        quote = c;
      }
    }
    quoteAt = Math.max(quoteAt, to);
  };

  CSS_TOKEN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CSS_TOKEN.exec(css)) !== null) {
    let start = m.index;
    let end: number;
    let replacement: string;
    /** What this token IS, once an escaped name has been decoded. */
    let kind: "import" | "image-set" | "url";

    if (m[0][0] === "\\") {
      // AN ESCAPE. Almost always inside a string and none of our business; occasionally it is a
      // character of a FUNCTION NAME written to hide it from the three literal alternatives —
      // `\75 rl(…)`, `\69 mage-set(…)`, `@\69 mport …`. See {@link escapedIdentAt}.
      advanceQuote(start);
      // Inside a string it is TEXT. See {@link advanceQuote}.
      if (quote !== null) continue;
      const ident = escapedIdentAt(css, start);
      const decoded = decodeCssEscapes(ident.name).toLowerCase();
      // A FUNCTION token is the identifier IMMEDIATELY followed by `(` — CSS Syntax §4.3.4 admits
      // no whitespace there, and neither does this: `\75 rl (x)` is an ident beside a
      // parenthesized group, it fetches nothing, and treating it as a url would be a false
      // positive in a sanitizer.
      const isFunction = css[ident.end] === "(";
      // An at-rule's name is not followed by `(` at all; the `@` before it is what names it.
      const atRule = !isFunction && ident.start > 0 && css[ident.start - 1] === "@";
      if (atRule && decoded === "import") {
        start = ident.start - 1;
        kind = "import";
        CSS_TOKEN.lastIndex = ident.end;
      } else if (isFunction && (decoded === "image-set" || decoded === "-webkit-image-set")) {
        start = ident.start;
        kind = "image-set";
        CSS_TOKEN.lastIndex = ident.end + 1;
      } else if (isFunction && decoded === "url") {
        start = ident.start;
        kind = "url";
        CSS_TOKEN.lastIndex = ident.end + 1;
      } else {
        continue;
      }
    } else if (m[0][0] === "@") {
      kind = "import";
    } else if (m[0].endsWith("image-set(")) {
      kind = "image-set";
    } else {
      kind = "url";
    }

    if (kind === "import") {
      // `@import`, and only when the at-rule NAME ends here. An unterminated prelude runs to
      // the end of the sheet — CSS Syntax §5.4.2 ends an at-rule at EOF — so cutting to EOS is
      // not a shortcut, it is the same span the browser would have consumed.
      if (continuesIdent(css.charCodeAt(CSS_TOKEN.lastIndex))) continue;
      const semi = endOfAtRule(css, CSS_TOKEN.lastIndex);
      end = semi === -1 ? css.length : semi + 1;
      for (const url of remoteUrlsIn(css.slice(CSS_TOKEN.lastIndex, end))) onSheet(url);
      replacement = CUT;
    } else if (kind === "image-set") {
      // AN UNCLOSED FUNCTION IS STILL A REFERENCE. CSS Syntax §4.3.6 closes a `url` token at
      // EOF and returns it, so "copy the remainder verbatim and stop" would leave a live,
      // uncounted remote url behind — the DoS-safe answer and the leak-unsafe one. Everything
      // from the token to the end goes.
      const close = closingParen(css, CSS_TOKEN.lastIndex);
      end = close === -1 ? css.length : close + 1;
      const inner = css.slice(CSS_TOKEN.lastIndex, end);
      const remote = remoteUrlsIn(inner);
      for (const url of remote) onRemote(url); // counted even though the whole set is dropped
      // THE SAME NARROWING AS THE `url()` BRANCH BELOW, for the same reason: a set whose
      // candidates are relative is not a set with no urls in it. The whole set goes unless
      // EVERY candidate is inert — a set is one declaration and there is no partial answer.
      const allInert = urlsIn(inner).every((u) => INERT_CSS_URL.test(u));
      // AND a set whose candidate arrives by substitution is a set we have not read. See
      // {@link defersSubstitution}: `image-set(var(--x) 1x)` presents no candidates at all, so
      // the inert test above passes vacuously and the set was kept.
      replacement = remote.length > 0 || close === -1 || !allInert || defersSubstitution(inner)
        ? "none"
        : css.slice(start, end);
    } else {
      const token = readUrlToken(css, CSS_TOKEN.lastIndex);
      end = token === null ? css.length : token.end;
      const raw = token === null ? css.slice(CSS_TOKEN.lastIndex) : token.raw;
      const url = decodeCssEscapes(raw).trim();
      if (REMOTE_URL.test(url)) {
        const proxied = onRemote(url);
        replacement = proxied === null ? "none" : `url("${cssString(proxied)}")`;
      } else if (token === null) {
        replacement = "none"; // unterminated: the browser reads it to EOF, so so do we
      } else if (CID_URL.test(url) && onCid) {
        // A `cid:` in an inline style names a part of this very message — same contract as the
        // `<img>` branch: the callback answers with the gated URL or `null`, and null
        // keeps the reference verbatim (inert; it fetches nothing and paints nothing). The
        // substituted value is written through {@link cssString} like the proxy's, though a
        // value that passed the gate has nothing to escape.
        const cid = cidOfSrc(url);
        const resolved = cid ? onCid(cid) : null;
        replacement = resolved === null ? css.slice(start, end) : `url("${cssString(resolved)}")`;
      } else if (INERT_CSS_URL.test(url)) {
        // `data:` (and `cid:` where no resolver was handed in — a `<style>` SHEET) stay,
        // verbatim. Nothing is fetched by them.
        replacement = css.slice(start, end);
      } else {
        // NOT remote, NOT inert — a relative or protocol-relative reference, which the frame
        // resolves against the embedder and can therefore fetch. See {@link INERT_CSS_URL}.
        // Not counted through `onRemote`: the reader's blocked list names hosts the SENDER
        // asked for, and this url names none — showing them `/api/messages/…` would be a
        // sentence about our own origin, not about the message.
        replacement = "none";
      }
    }

    out += css.slice(copied, start) + replacement;
    copied = end;
    // Keep the quote cursor with the scan: the state is about the ORIGINAL text, which is where
    // every subsequent match is found.
    advanceQuote(end);
    CSS_TOKEN.lastIndex = end;
  }
  return copied === 0 ? css : out + css.slice(copied);
}

/** A height given by the window, as a value of its own: not in a name (`.h-100vh`) or an escaped one. */
const WINDOW_HEIGHT = /(?<=^|[\s:,*]|[^\\]\()([+-]?(?:\d+(?:\.\d*)?|\.\d+))[sld]?v[hb](?=$|[\s;),}!*/])/gi;
/** What is the sender's own text in a sheet: comments, strings, addresses and escapes. Each runs to its end or the sheet's. */
const CSS_OWN_TEXT = String.raw`/\*[\s\S]*?(?:\*/|$)|"(?:[^"\\\n]|\\[\s\S])*"?|'(?:[^'\\\n]|\\[\s\S])*'?|url\((?:"[^"]*"?|'[^']*'?|[^)"'])*\)?|\\[\s\S]`;
/** That text, left alone; a whole `height`; or any other value. */
const WINDOW_HEIGHTS = new RegExp(
  `${CSS_OWN_TEXT}|(?<=^|[\\s;{}/])(?<box>(?:height|block-size)\\s*:[^;{}"'\\\\]*)|(?<value>${WINDOW_HEIGHT.source})`, "gi",
);

/**
 * A LETTER'S WINDOW IS AS TALL AS THE LETTER, so "as tall as the window" names no height: written out in px at the one
 * height its conditions are decided at, before the letter reaches the frame. Left in, a box of `100vh` grew with the
 * frame that was made for it: what stood below it slid out of the frame, and WebKit, which hands a frame its new height
 * a task late, added as much again at every measure, up to {@link MAX_FRAME_PX}.
 *
 * A box of exactly that height holds its words all the same: they can need more than the height written here, and light
 * words below the end of a dark box stand on white. Also where the sender names a least height beside it. A picture holds no
 * words, only its own shape, which can be many times that height: the frame's sheet takes it out again.
 */
function atWindowHeight<T extends string | null>(css: T): T {
  if (css === null || !/v[hb]/i.test(css)) return css;
  const px = (value: string): string =>
    value.replace(WINDOW_HEIGHT, (_, n: string) => `${Math.round(Number(n) * PROBE_PX) / 100}px`);
  return css.replace(WINDOW_HEIGHTS, (...m) => {
    const all = m[0] as string;
    const { box, value } = m.at(-1) as { box?: string; value?: string };
    if (box === undefined) return value === undefined ? all : px(value);
    const held = px(box);
    return held === box ? box : `${held.trimEnd()};min-height:var(--ohmail-holds,fit-content) !important`;
  }) as T;
}

/**
 * Rewrite remote `url()` in ONE element's inline `style` by the same rule.
 *
 * This one runs AFTER the sanitizer, and it is allowed to because it writes an ATTRIBUTE: the
 * html serializer quotes every attribute value and escapes `&` and `"` inside it, so a value
 * cannot end its own attribute however it is composed. Element TEXT has no such property,
 * which is the whole of {@link CUT}.
 */
function neutraliseStyleAttr(
  el: Element,
  onRemote: (url: string) => string | null,
  onCid?: (cid: string) => string | null,
): void {
  const style = el.getAttribute("style");
  /**
   * The fast path has to know every spelling the scanner knows, or it decides on the scanner's
   * behalf that there is nothing to scan. This precheck skips `neutraliseCss` on the majority
   * of style attributes; it listed the three LITERAL token starts, and when the scanner learned
   * escaped function names this did not — so `style="background:\75 rl(/api/…)"` reached the
   * frame intact, on the easiest surface to put one. A backslash now hands it to the scanner:
   * the same anchor `CSS_TOKEN` uses, and over-inclusion here is free — on text that names
   * nothing the scanner returns the input unchanged.
   */
  if (!style || !/url\(|image-set\(|@import|\\/i.test(style)) return;
  el.setAttribute("style", neutraliseCss(style, onRemote, undefined, onCid));
}

// ── links ──────────────────────────────────────────────────────────────────────────────

/**
 * Does the visible text of this link disagree with where it goes? The case:
 * a link labelled "Manage your subscription" pointing at
 * `tracker.example.com/ls/click?u=…` — the honest thing is to say the
 * destination out loud rather than hide it or refuse the link. The test is
 * deliberately narrow: the visible text NAMES A HOST (any one it names),
 * and it is not the host the link goes to. Broadening to "the text is not
 * the url" would flag every ordinary link — a warning that means nothing by
 * the second one. A label a bidi control reorders is judged by whether it
 * could spell a host at all: it may draw an order its text does not hold.
 * A host in another script or width is read as the URL parser reads it.
 */
export function textDisagreesWithHref(text: string, host: string): boolean {
  if (REORDERS_LABEL.test(text) && maySpellHost(text)) return true;
  // Read twice: without what draws nothing, and with the hair-thin spaces closed up too.
  const drawn = withoutFiller(text).replace(DRAWS_NOTHING, "").normalize("NFC");
  const read = foldFullStops(drawn);
  const joined = foldFullStops(drawn.replace(NARROW_SPACE, ""));
  return namesAnotherHost(read, host) || (joined !== read && namesAnotherHost(joined, host));
}

/** Explicit embeddings, overrides and isolates: what follows may be drawn in another order. */
const BIDI_CONTROL = /[\u{202a}-\u{202e}\u{2066}-\u{2069}]/u;
const BIDI_CONTROLS = /[\u{202a}-\u{202e}\u{2066}-\u{2069}]/gu;
/** Those, and the strong right-to-left marks: drawing nothing, they still carry digits across a dot. */
const REORDERS_LABEL = /[\u{061c}\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}]/u;
/** What draws nothing beyond the shared filler: variation selectors, Hangul fillers, U+007F to U+009F. */
const DRAWS_NOTHING = /[\p{Default_Ignorable_Code_Point}\u007f-\u009f]/gu;
/** Spaces thin enough to pass for none: six-per-em to hair, narrow no-break, medium mathematical. */
const NARROW_SPACE = /[\u{2006}-\u{200a}\u{202f}\u{205f}]/gu;
/** The ideographic, full-width and halfwidth ideographic full stops: dots in a host (UTS 46). */
const FULL_STOPS = /[\u{3002}\u{ff0e}\u{ff61}]/gu;

/** Whether a label could spell an ASCII host in some order: a full stop and two ASCII letters, folded. */
function maySpellHost(text: string): boolean {
  const folded = text.replace(FULL_STOPS, ".").normalize("NFKC");
  return folded.includes(".") && /[a-z][^a-z]*[a-z]/i.test(folded);
}

/**
 * A full stop of another width is a dot between characters that fold to ASCII letters or digits,
 * and a space anywhere else, where it ends a sentence: "テキスト。次の文" names no host.
 */
function foldFullStops(text: string): string {
  return text.replace(FULL_STOPS, (_stop: string, at: number) =>
    foldsToAsciiAlnum([...text.slice(Math.max(0, at - 2), at)].pop()) &&
    foldsToAsciiAlnum([...text.slice(at + 1, at + 3)][0]) ? "." : " ");
}

function foldsToAsciiAlnum(char: string | undefined): boolean {
  const folded = char?.normalize("NFKC") ?? "";
  return /^[a-z0-9]$/i.test(folded);
}

/** Every host the text names, in one linear pass with no window: a decoy can stand anywhere. */
function namesAnotherHost(text: string, host: string): boolean {
  for (const word of text.split(/\s+/)) {
    const named = hostNamedBy(word);
    if (named && (!host || (named !== host && !host.endsWith(`.${named}`)))) return true;
  }
  return false;
}

/** Runs of the characters an ASCII host is spelled with. No `u` flag: `iu` folds U+017F and U+212A into it. */
const HOST_RUN = /[a-z0-9.-]+/gi;
/** A letter, mark or digit outside ASCII. */
const OTHER_SCRIPT = /(?![\0-\x7f])[\p{L}\p{M}\p{N}]/u;
/** Runs of the characters a host in any script is spelled with. */
const IDN_RUN = /[\p{L}\p{M}\p{N}.-]+/gu;
const ASCII_LAST_LABEL = /^[a-z]{2,}$/;
const IDN_LAST_LABEL = /^\p{L}[\p{L}\p{M}]+$/u;
/**
 * Cyrillic and Greek letters drawn as ASCII ones (а с е о р х у і ј ӏ ѕ ԁ һ, ο α ν, and the capitals
 * drawn as Latin ones), and marks over them.
 */
const ASCII_LOOK_ALIKES = new RegExp("^[\\u0430\\u0441\\u0435\\u043e\\u0440\\u0445\\u0443\\u0456\\u0458\\u04cf" +
  "\\u0455\\u0501\\u04bb\\u03bf\\u03b1\\u03bd\\u0405\\u0406\\u0408\\u04c0\\u0410\\u0412\\u0415\\u041a" +
  "\\u041c-\\u041e\\u0420-\\u0423\\u0425\\u0391\\u0392\\u0395-\\u0397\\u0399\\u039a\\u039c\\u039d\\u039f" +
  "\\u03a1\\u03a4\\u03a5\\u03a7\\p{M}]+$", "u");

/**
 * The host one word of a label names, lower-cased, or "": its first run of host characters that
 * spells one decides. A word with a letter, mark or digit outside ASCII is folded (NFKC) first, and
 * one still in another script is read through the URL parser (UTS 46), whole: a letter of another
 * script glued to an ASCII host (`рank.example`) makes another host, never that host minus a letter.
 * A last label with no ASCII letter ends a host only as a delegated top-level domain or in letters
 * drawn as ASCII ones, so prose glued by a dot ("1.查看详情", "ул.Ленина") names none. Null once a
 * reading would pass `budget`.
 */
function hostNamedBy(word: string, budget?: { left: number }): string | null {
  if (!OTHER_SCRIPT.test(word)) return asciiHostNamedBy(word);
  const folded = word.normalize("NFKC");
  if (!/[^\0-\x7f]/.test(folded)) return asciiHostNamedBy(folded);
  for (const [run] of folded.matchAll(IDN_RUN)) {
    const shaped = hostOfRun(run, IDN_LAST_LABEL);
    if (shaped === "") continue;
    const last = lastLabelOf(run);
    if (!/[A-Za-z]/.test(last) && !ASCII_LOOK_ALIKES.test(last)) {
      if (budget !== undefined && budget.left-- <= 0) return null;
      if (!IDN_TLDS.has(idnHostOfRun(shaped.slice(shaped.lastIndexOf(".") + 1)))) continue;
    }
    if (budget !== undefined && budget.left-- <= 0) return null;
    return idnHostOfRun(shaped);
  }
  return "";
}

/** A host-shaped run's last label as written, before its trailing dots. */
function lastLabelOf(run: string): string {
  let end = run.length;
  while (end > 0 && run[end - 1] === ".") end--;
  return run.slice(run.lastIndexOf(".", end - 1) + 1, end);
}

function asciiHostNamedBy(word: string): string {
  HOST_RUN.lastIndex = 0;
  for (let m = HOST_RUN.exec(word); m !== null; m = HOST_RUN.exec(word)) {
    const named = hostOfRun(m[0]);
    if (named !== "") return named;
  }
  return "";
}

/**
 * The host a run spells, lower-cased, or "": with its edge dots dropped, two or more non-empty
 * labels, the last two or more letters (in another script, a letter, then letters or marks).
 * Split, never a nested quantifier.
 */
function hostOfRun(run: string, lastLabel = ASCII_LAST_LABEL): string {
  const parts = run.toLowerCase().split(".");
  let from = 0;
  let to = parts.length;
  while (from < to && parts[from] === "") from++;
  while (to > from && parts[to - 1] === "") to--;
  if (to - from < 2 || !lastLabel.test(parts[to - 1]!)) return "";
  for (let i = from; i < to; i++) if (parts[i] === "") return "";
  return parts.slice(from, to).join(".");
}

/** The URL parser's readings of label runs, cleared whole when full: a label names one host often. */
const IDN_HOSTS = new Map<string, string>();
const IDN_HOSTS_MAX = 1_024;
/** A run longer than a domain name is read again each time, never kept: the memo stays small. */
const IDN_HOST_KEPT_CHARS = 253;

/**
 * A lower-cased run's host as the URL parser reads it (A-labels), or the run itself when the parser
 * refuses it: that never equals or ends a host it accepted, so it names another. The parser reads
 * the lower-cased run, so a remembered reading is the one a fresh one would give.
 */
function idnHostOfRun(run: string): string {
  let host = IDN_HOSTS.get(run);
  if (host === undefined) {
    try {
      host = new URL(`http://${run}/`).hostname;
    } catch {
      host = run;
    }
    if (run.length <= IDN_HOST_KEPT_CHARS) {
      if (IDN_HOSTS.size >= IDN_HOSTS_MAX) IDN_HOSTS.clear();
      IDN_HOSTS.set(run, host);
    }
  }
  return host;
}

/** URL readings a letter's styles may take: past them, what they draw may name any host. */
const STYLE_URL_READINGS = 32;

/**
 * Every host a text names read alone, as {@link textDisagreesWithHref} reads it, for a reading
 * made once per letter; null when it may be drawn in an order that spells one, or once the
 * letter's `budget` of URL readings is spent.
 */
function hostsNamedBy(text: string, budget: { left: number }): string[] | null {
  if (REORDERS_LABEL.test(text) && maySpellHost(text)) return null;
  const drawn = withoutFiller(text).replace(DRAWS_NOTHING, "").normalize("NFC");
  const read = foldFullStops(drawn);
  const joined = foldFullStops(drawn.replace(NARROW_SPACE, ""));
  const out: string[] = [];
  for (const reading of joined === read ? [read] : [read, joined]) {
    for (const word of reading.split(/\s+/)) {
      const named = hostNamedBy(word, budget);
      if (named === null) return null;
      if (named !== "") out.push(named);
    }
  }
  return out;
}

/** Whether a host in `named` (null: any host) is neither `host` nor a domain `host` sits under. */
function namesOtherThan(named: ReadonlySet<string> | null, host: string): boolean {
  if (named === null) return true;
  // Only `host` and the domains above it agree, so this answers within a few steps.
  for (const n of named) if (n !== host && !host.endsWith(`.${n}`)) return true;
  return false;
}

/**
 * The frame's note: a link is marked when any reading of its label names a host it does not go
 * to — whole, as the shared rule draws it ({@link unseen}), or as the browser draws it from its
 * defaults and the letter's sheets ({@link drawHints}), each of its text nodes alone, and what the
 * letter's styles draw as text ({@link generatedIn}) — or when it holds a link. A label that it,
 * what surrounds it ({@link reorderedAround}) or the sheets may draw in another order is judged by
 * whether it could spell one. No label is read past a link inside it, so each text node is read
 * once.
 */
function markElsewhere(root: Element, links: readonly Element[]): void {
  if (links.length === 0) return;
  const hints = drawHints(root);
  const around = hints.reordersAll ? null : reorderedAround(root, new Set(links), hints);
  // A string the styles draw stands wherever a rule puts it: read once, held against every link.
  let generated: Set<string> | null = new Set();
  const budget = { left: STYLE_URL_READINGS };
  for (const text of hints.drawn) {
    const named = hostsNamedBy(text, budget);
    if (named === null) {
      generated = null;
      break;
    }
    for (const n of named) generated.add(n);
  }
  for (const a of links) {
    const host = a.getAttribute("data-ohmail-host") ?? "";
    const label = labelOfLink(a, hints);
    const reordered = label !== null && (label.reordered || around === null || around.has(a));
    if (label === null || namesOtherThan(generated, host) || (reordered && maySpellHost(label.whole)) ||
      textDisagreesWithHref(label.whole, host) ||
      (label.drawn !== label.whole && textDisagreesWithHref(label.drawn, host)) ||
      (label.sheetDrawn !== label.drawn && textDisagreesWithHref(label.sheetDrawn, host)) ||
      (label.texts.length > 1 && label.texts.some((t) => textDisagreesWithHref(t, host))) ||
      label.attrs.some((v) => textDisagreesWithHref(v, host))) {
      a.setAttribute("data-ohmail-elsewhere", "1");
    }
  }
}

/** A label's three readings, its text nodes one by one, and the attribute values attr() may draw. */
interface LinkLabel { whole: string; drawn: string; sheetDrawn: string; reordered: boolean; texts: string[]; attrs: string[] }

/**
 * A frame link's label read three ways in one iterative walk, never `innerText`, or null when it
 * holds a link. A node's level: 0 drawn, 1 hidden from the sheet reading, 2 from both drawn ones.
 * Every text node is also kept alone, hidden ones too.
 */
function labelOfLink(a: Element, hints: DrawHints): LinkLabel | null {
  const label: LinkLabel = { whole: "", drawn: "", sheetDrawn: "", reordered: reorders(a, hints), texts: [], attrs: [] };
  readAttrs(a, hints.attrs, label.attrs);
  const nodes: Node[] = [];
  const levels: number[] = [];
  const pushChildren = (el: Element, level: number): void => {
    // A closed details draws its first summary and nothing else.
    const summary = el.localName === "details" && !el.hasAttribute("open") ? firstSummaryOf(el) : undefined;
    for (let c = el.lastChild; c !== null; c = c.previousSibling) {
      nodes.push(c);
      levels.push(summary !== undefined && c !== summary ? Math.max(level, 1) : level);
    }
  };
  pushChildren(a, 0);
  while (nodes.length > 0) {
    const n = nodes.pop()!;
    const level = levels.pop()!;
    if (n.nodeType === 3) {
      const text = n.nodeValue ?? "";
      label.whole += text;
      label.texts.push(text);
      if (level < 2) label.drawn += text;
      if (level < 1) label.sheetDrawn += text;
      continue;
    }
    if (n.nodeType !== 1) continue;
    const el = n as Element;
    if (el.localName === "a" && el.hasAttribute("href")) return null;
    if (reorders(el, hints)) label.reordered = true;
    readAttrs(el, hints.attrs, label.attrs);
    pushChildren(el, Math.max(level, unseen(el) ? 2 : el.localName === "rp" || hints.hidden.has(el) ? 1 : 0));
  }
  return label;
}

/** The values of the attributes attr() may draw on one element: those named, or every one (null). */
function readAttrs(el: Element, names: readonly string[] | null, into: string[]): void {
  if (names === null) {
    for (let i = 0; i < el.attributes.length; i++) into.push(el.attributes[i]!.value);
    return;
  }
  for (const name of names) {
    const value = el.getAttribute(name);
    if (value !== null) into.push(value);
  }
}

function firstSummaryOf(details: Element): Element | null {
  for (const c of details.children) if (c.localName === "summary") return c;
  return null;
}

/**
 * The embedding, override and isolate controls left open, each with the node whose text holds it,
 * and where the isolates among them stand, so a PDI finds its isolate in one step.
 */
interface OpenControls { at: (Node | null)[]; isolates: number[] }

/**
 * The links that what surrounds them may draw in another order: an ancestor that may
 * ({@link reorders}), or a control left open before them. One walk in document order. A control
 * closes only by its own PDF or PDI in the same element (an isolate between them keeps it open),
 * and never at a block, which the letter can draw inline.
 */
function reorderedAround(root: Element, links: ReadonlySet<Element>, hints: DrawHints): Set<Element> {
  const out = new Set<Element>();
  const open: OpenControls = { at: [], isolates: [] };
  const nodes: Node[] = [root];
  const under: boolean[] = [false];
  while (nodes.length > 0) {
    const n = nodes.pop()!;
    const up = under.pop()!;
    if (n.nodeType === 3) {
      const text = n.nodeValue ?? "";
      if (BIDI_CONTROL.test(text)) trackControls(text, n.parentNode, open);
      continue;
    }
    if (n.nodeType !== 1) continue;
    const el = n as Element;
    if ((up || open.at.length > 0) && links.has(el)) out.add(el);
    const below = up || reorders(el, hints);
    for (let c = el.lastChild; c !== null; c = c.previousSibling) {
      nodes.push(c);
      under.push(below);
    }
  }
  return out;
}

/** One text's controls: PDF closes the last embedding or override, PDI the last isolate and all it holds. */
function trackControls(text: string, at: Node | null, open: OpenControls): void {
  for (const [c] of text.matchAll(BIDI_CONTROLS)) {
    const top = open.at.length - 1;
    const isolate = open.isolates[open.isolates.length - 1] ?? -1;
    if (c === "\u{202c}") {
      if (top > isolate && open.at[top] === at) open.at.pop();
    } else if (c === "\u{2069}") {
      if (isolate >= 0 && open.at[isolate] === at) {
        open.at.length = isolate;
        open.isolates.pop();
      }
    } else {
      if (c >= "\u{2066}") open.isolates.push(open.at.length);
      open.at.push(at);
    }
  }
}

/** A declaration that may draw text out of its order: a direction but ltr, a unicode-bidi but normal. */
const BIDI_DECLARATION = /(?:^|[;\s])(?:direction\s*:\s*(?!ltr\b)[a-z-]|unicode-bidi\s*:\s*(?!normal\b)[a-z-])/i;
/** Right-to-left letters and marks, and the bidi controls: what a dir of auto can resolve right to left on. */
const RTL_CAPABLE = /[\u{0590}-\u{08ff}\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}\u{fb1d}-\u{fdff}\u{fe70}-\u{fefe}\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

/**
 * Whether an element may draw its text in another order: a bdo (an override whatever its dir), a
 * dir of rtl, or of auto (a bdi's unless it says ltr or rtl) in a letter whose text could resolve
 * it right to left, or such a declaration in its style or the letter's sheets. Left to right
 * reorders no ASCII.
 */
function reorders(el: Element, hints: DrawHints): boolean {
  const said = (el.getAttribute("dir") ?? "").trim().toLowerCase();
  const dir = el.localName === "bdi" && said !== "ltr" && said !== "rtl" ? "auto" : said;
  return el.localName === "bdo" || dir === "rtl" || (dir === "auto" && hints.autoRtl) ||
    BIDI_DECLARATION.test(cssPlain(el.getAttribute("style") ?? "")) || hints.reordered.has(el);
}

/** CSS as its tokenizer reads a keyword: comments out (none inside a string), escapes decoded. Linear. */
function cssPlain(css: string): string {
  if (!css.includes("\\") && !css.includes("/*")) return css;
  let out = "";
  let from = 0;
  let quote = "";
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    if (ch === "\\") i = pastCssEscape(css, i) - 1;
    else if (quote !== "") quote = ch === quote || ch === "\n" ? "" : quote;
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      out += css.slice(from, i);
      i = end < 0 ? css.length : end + 1;
      from = i + 1;
    }
  }
  return decodeCssEscapes(out + css.slice(from));
}

/**
 * What the letter's own sheets hide or reorder, as far as {@link sheetSubjects} reads them; whether
 * they may reorder any link (by a rule the reading cannot match, a rule for the frame's own html or
 * body, or a control drawn as generated content); and whether a dir of auto may resolve right to
 * left (the letter's text holds a right-to-left letter, mark or control).
 */
interface DrawHints {
  hidden: ReadonlySet<Element>;
  reordered: ReadonlySet<Element>;
  reordersAll: boolean;
  autoRtl: boolean;
  /** The strings the letter's styles may draw as text, decoded ({@link generatedIn}). */
  drawn: readonly string[];
  /** The attributes attr() reads, or null for every one (past {@link MAX_ATTR_NAMES} names). */
  attrs: readonly string[] | null;
}

/** The subjects a letter's rules ask the sheet reading to match. */
interface SheetRules { hide: string[]; bidi: string[]; reordersAll: boolean }

/**
 * At most this many rule subjects are matched per letter, each at most this long and of this
 * many simple selectors ({@link cheapSubject}).
 */
const MAX_SHEET_SUBJECTS = 32;
const MAX_SUBJECT_CHARS = 64;
const MAX_SUBJECT_PARTS = 4;

/**
 * What a `display:none` rule, or one that may draw right to left, in the letter's sheets matches
 * by its subject, cascade and media ignored: more hidden only quiets the sheet reading, which the
 * other two back. A subject is one cheap compound, so each match is one pass over the letter at a
 * few compares per element.
 */
function drawHints(root: Element): DrawHints {
  const rules: SheetRules = { hide: [], bidi: [], reordersAll: false };
  const generated: Generated = { strings: [], attrs: new Set() };
  let readsAttributes = false;
  for (const style of root.querySelectorAll("style")) {
    const css = style.textContent ?? "";
    // Generated content draws a control the sheet spells, or one an attribute holds.
    const plain = cssPlain(css);
    if (BIDI_CONTROL.test(plain)) rules.reordersAll = true;
    if (/\battr\(/i.test(plain)) readsAttributes = true;
    sheetSubjects(css, rules);
    generatedIn(css, plain, generated, false);
  }
  for (const el of root.querySelectorAll("[style]")) {
    const css = el.getAttribute("style") ?? "";
    generatedIn(css, cssPlain(css), generated, true);
  }
  if (!rules.reordersAll) rules.reordersAll = attributeHoldsControl(root, readsAttributes);
  if (!rules.reordersAll && rules.bidi.length > 0) rules.reordersAll = rules.bidi.some(matchesFrameRoot(root.ownerDocument));
  const matched = (list: readonly string[]): Set<Element> => {
    const out = new Set<Element>();
    for (const s of list) {
      try {
        for (const el of root.querySelectorAll(s)) out.add(el);
      } catch {
        // A subject this engine cannot parse matches nothing, as in the browser.
      }
    }
    return out;
  };
  return {
    hidden: matched(rules.hide),
    reordered: rules.reordersAll ? new Set() : matched(rules.bidi),
    reordersAll: rules.reordersAll,
    autoRtl: RTL_CAPABLE.test(root.textContent ?? ""),
    drawn: generated.strings,
    attrs: generated.attrs.size > MAX_ATTR_NAMES ? null : [...generated.attrs],
  };
}

/** Whether a subject matches the frame's own html or body as {@link buildMailDocument} writes them. */
function matchesFrameRoot(doc: Document): (subject: string) => boolean {
  const html = doc.createElement("html");
  for (const name of ["data-ohmail-dark", "data-ohmail-reflow", "style"]) html.setAttribute(name, "");
  const body = doc.createElement("body");
  return (s) => {
    try {
      return html.matches(s) || body.matches(s);
    } catch {
      return false;
    }
  };
}

/**
 * Whether a style in the letter, decoded, holds an embedding, override or isolate control (a q's
 * quotes, a list marker), or any attribute does when a sheet or a style reads attributes.
 */
function attributeHoldsControl(root: Element, sheetReads: boolean): boolean {
  let reads = sheetReads;
  for (const el of root.querySelectorAll("[style]")) {
    const plain = cssPlain(el.getAttribute("style") ?? "");
    if (BIDI_CONTROL.test(plain)) return true;
    if (/\battr\(/i.test(plain)) reads = true;
  }
  if (!reads) return false;
  for (const el of root.querySelectorAll("*")) {
    const attrs = el.attributes;
    for (let i = 0; i < attrs.length; i++) if (BIDI_CONTROL.test(attrs[i]!.value)) return true;
  }
  return false;
}

/**
 * Collect the subjects of one sheet's rules that hide or reorder, up to {@link MAX_SHEET_SUBJECTS}.
 * At-rule blocks are read through and a nested rule stands alone; comments are skipped, strings
 * and escapes kept whole. A reordering rule left unmatched may reorder any link. Linear.
 */
function sheetSubjects(css: string, into: SheetRules): void {
  const stack: { selector: string | null; decl: string }[] = [{ selector: null, decl: "" }];
  let pending = "";
  const close = (): void => {
    const level = stack.pop()!;
    const decl = cssPlain(level.decl + pending);
    pending = "";
    if (level.selector === null) return;
    const hides = hiddenByOwnStyle(decl);
    const bidi = BIDI_DECLARATION.test(decl);
    if (!hides && !bidi) return;
    for (const s of subjectsOf(level.selector)) {
      if (into.hide.length + into.bidi.length < MAX_SHEET_SUBJECTS && cheapSubject(s)) {
        if (hides) into.hide.push(s);
        if (bidi) into.bidi.push(s);
      } else if (bidi) {
        into.reordersAll = true;
      }
    }
  };
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end < 0 ? css.length : end + 1;
    } else if (ch === "\\") {
      const past = pastCssEscape(css, i);
      pending += css.slice(i, past);
      i = past - 1;
    } else if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== ch && css[j] !== "\n") j = css[j] === "\\" ? pastCssEscape(css, j) : j + 1;
      pending += css.slice(i, j + 1);
      i = j;
    } else if (ch === "{") {
      const selector = pending.trim();
      pending = "";
      stack.push({ selector: selector.startsWith("@") ? null : selector, decl: "" });
    } else if (ch === ";") {
      stack[stack.length - 1]!.decl += `${pending};`;
      pending = "";
    } else if (ch === "}") {
      if (stack.length > 1) close();
      else pending = "";
    } else {
      pending += ch;
    }
  }
  while (stack.length > 1) close();
}

/**
 * Whether a subject costs a few compares per element: a type or `*`, then classes, ids and
 * attributes tested for presence or equality, {@link MAX_SUBJECT_PARTS} in all. A word-list,
 * prefix, suffix or substring test reads a whole value each time, so a letter's long values set
 * its cost; a namespace, pseudo-class, function or nesting is never plain.
 */
function cheapSubject(s: string): boolean {
  if (s.length > MAX_SUBJECT_CHARS) return false;
  let i = 0;
  const name = (): boolean => {
    const from = i;
    while (i < s.length && (s[i] === "\\" || /[\w-]/.test(s[i]!) || s.charCodeAt(i) > 0x7f)) {
      i = s[i] === "\\" ? pastCssEscape(s, i) : i + 1;
    }
    return i > from;
  };
  const gap = (): void => {
    while (i < s.length && /\s/.test(s[i]!)) i++;
  };
  if (s[0] === "*") i = 1;
  else name();
  let parts = i > 0 ? 1 : 0;
  while (i < s.length) {
    const ch = s[i++];
    if (ch === "[") {
      gap();
      if (!name()) return false;
      gap();
      if (s[i] === "=") {
        i++;
        gap();
        const quote = s[i];
        if (quote === '"' || quote === "'") {
          i++;
          while (i < s.length && s[i] !== quote) i = s[i] === "\\" ? pastCssEscape(s, i) : i + 1;
          if (i >= s.length) return false;
          i++;
        } else if (!name()) return false;
        gap();
        if (/[is]/i.test(s[i] ?? "")) {
          i++;
          gap();
        }
      }
      if (s[i++] !== "]") return false;
    } else if ((ch !== "." && ch !== "#") || !name()) {
      return false;
    }
    if (++parts > MAX_SUBJECT_PARTS) return false;
  }
  return parts > 0;
}

/**
 * The last compound of each alternative in a selector list ({@link cheapSubject} decides which
 * are matched). Commas and combinators inside brackets, strings and escapes are data.
 */
function subjectsOf(selector: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let start = -1;
  let fresh = true;
  const take = (end: number): void => {
    const s = start < 0 ? "" : selector.slice(start, end).trim();
    if (s !== "") out.push(s);
    start = -1;
    fresh = true;
  };
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]!;
    if (quote !== "") {
      if (ch === "\\") i = pastCssEscape(selector, i) - 1;
      else if (ch === quote) quote = "";
      continue;
    }
    if (depth === 0 && ch === ",") { take(i); continue; }
    if (depth === 0 && (ch === ">" || ch === "+" || ch === "~" || /\s/.test(ch))) { fresh = true; continue; }
    if (fresh) { start = i; fresh = false; }
    if (ch === "\\") i = pastCssEscape(selector, i) - 1;
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth = Math.max(0, depth - 1);
  }
  take(selector.length);
  return out;
}

/** What a letter's styles may draw as text: the strings they draw, and the attributes attr() reads. */
interface Generated { strings: string[]; attrs: Set<string> }

/** Attribute names read per element; a letter whose styles read more has every attribute read. */
const MAX_ATTR_NAMES = 8;

/** An attr() and the attribute it reads, a namespace prefix aside. Read over decoded, comment-free CSS. */
const ATTR_READ = /\battr\(\s*(?:[\w-]*\|)?([\w-]+)/gi;

/**
 * Collect what one sheet, or one style attribute (`declarations`), may draw as text: the strings of
 * every declaration and at-rule descriptor, whatever its name (a list of the properties that draw
 * misses the next one: an `@property`'s initial value, a hyphen, an overflow mark), the identifiers
 * of an `@counter-style` too (a list marker draws its symbols), and the attributes attr() reads
 * (`plain`: the CSS with comments out and escapes decoded). A selector's or a prelude's strings
 * draw nothing. Comments are skipped, strings and escapes kept whole. Linear.
 */
function generatedIn(css: string, plain: string, into: Generated, declarations: boolean): void {
  for (const m of plain.matchAll(ATTR_READ)) into.attrs.add(m[1]!.toLowerCase());
  const counterStyle: boolean[] = [];
  let pending = "";
  const declare = (): void => {
    const text = pending;
    pending = "";
    if (counterStyle.length === 0 && !declarations) return;
    const colon = text.indexOf(":");
    if (colon < 0) return;
    drawnStrings(text.slice(colon + 1), into.strings, counterStyle[counterStyle.length - 1] === true);
  };
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end < 0 ? css.length : end + 1;
    } else if (ch === "\\") {
      const past = pastCssEscape(css, i);
      pending += css.slice(i, past);
      i = past - 1;
    } else if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== ch && css[j] !== "\n") j = css[j] === "\\" ? pastCssEscape(css, j) : j + 1;
      pending += css.slice(i, j + 1);
      i = j;
    } else if (ch === "{") {
      counterStyle.push(/^@counter-style\b/i.test(decodeCssEscapes(pending).trim()));
      pending = "";
    } else if (ch === ";") {
      declare();
    } else if (ch === "}") {
      declare();
      counterStyle.pop();
    } else {
      pending += ch;
    }
  }
  declare();
}

/**
 * The text a declaration's value draws, decoded: its strings, each alone and all of them side by
 * side (`"bank" ".example"` draws one word), and with `idents` its identifiers (an `@counter-style`
 * symbol may be one). A url() or an image-set() draws none of its own. Linear.
 */
function drawnStrings(value: string, out: string[], idents = false): void {
  let depth = 0;
  let skip = -1;
  let i = 0;
  let joined = "";
  let strings = 0;
  while (i < value.length) {
    const c = value[i]!;
    if (c === '"' || c === "'") {
      let j = i + 1;
      let body = "";
      while (j < value.length && value[j] !== c && value[j] !== "\n") {
        if (value[j] === "\\") {
          const past = pastCssEscape(value, j);
          // A backslash before a line break continues the string.
          if (!/[\n\r\f]/.test(value[j + 1] ?? "")) body += value.slice(j, past);
          j = past;
        } else {
          body += value[j];
          j += 1;
        }
      }
      if (skip < 0) {
        const text = decodeCssEscapes(body);
        out.push(text);
        joined += text;
        strings += 1;
      }
      i = j + 1;
      continue;
    }
    if (continuesIdent(value.charCodeAt(i))) {
      const ident = escapedIdentAt(value, i);
      const name = decodeCssEscapes(ident.name);
      if (value[ident.end] === "(") {
        depth += 1;
        if (skip < 0 && /^(?:-webkit-)?(?:url|image-set)$/i.test(name.trim())) skip = depth;
        i = ident.end + 1;
        continue;
      }
      if (idents && skip < 0) out.push(name);
      i = Math.max(ident.end, i + 1);
      continue;
    }
    if (c === "(") depth += 1;
    else if (c === ")") {
      if (depth === skip) skip = -1;
      depth = Math.max(0, depth - 1);
    }
    i += 1;
  }
  if (strings > 1) out.push(joined);
}

// ── how light is this mail? ────────────────────────────────────────────────────────────

/*
 * The dark rendering is one filter, `invert(1) hue-rotate(180deg)`, gated on the letter's own paper: invert
 * what is light, leave alone what is not. The reading is the shared gate's (`letterPaperOf` in
 * `@ohmail/client-engine`, which the phone runs too), at the frame's own width: the sender's conditions are
 * decided for the frame in the pre-pass below, so what the frame paints is what the gate read.
 */

/**
 * A colour this file computed, as CSS. Alpha is dropped deliberately — this is only ever used
 * to paint the frame's PAPER, which is the bottom-most surface and has nothing to blend with.
 */
export function cssColor(c: Rgb): string {
  const n = (v: number): number => Math.round(Math.min(Math.max(v, 0), 255));
  return `rgb(${n(c.r)},${n(c.g)},${n(c.b)})`;
}

// ── the sanitizer ──────────────────────────────────────────────────────────────────────

// ── simple or rigid: which of the two layouts this mail is ─────────────────────────────

/**
 * Reflow, don't shrink. Scale-to-fit was the only answer this viewer had, and it was wrong for most mail: the frame
 * is measured, found wider than the column, and the WHOLE DOCUMENT is shrunk — text included, whatever made it wide.
 * A plain business letter carrying one long tracked link measured wide for that link and rendered at 0.6 for its
 * entire length. So the mail is classified first: SIMPLE (no fixed canvas — personal, business and transactional
 * mail, the overwhelming majority) is REFLOWED — every declared width capped at the column, long words break, text at
 * the app's own reading size; a document with no fixed canvas has nothing to lose by reflowing. RIGID (a fixed layout
 * canvas wider than a reading column) is scaled as a whole in the reader.
 */

/**
 * One rule decides it, and it is the one the sender actually writes: a fixed newsletter canvas is always DECLARED —
 * `<table width="600">`, `style="width:600px"`, or `.card{width:600px}` in the sender's own stylesheet. No heuristic
 * about cell counts or nesting depth: a two-column grid built at percentages reflows perfectly well and is SIMPLE,
 * and a single-column card declared at 600 px is RIGID, because shrinking is what keeps its padding and images in
 * proportion. `max-width` is deliberately NOT a fixed width — it is a cap that already reflows below its value, the
 * responsive spelling, and treating it as rigid would put the best-behaved mail in the class built for the
 * worst-behaved. Read from the final document and the neutralised stylesheet, for {@link SanitizedMail.light}'s
 * reason: the answer has to be about the document the frame will build, not the html that arrived.
 */
export const RIGID_MIN_PX = 520;

/**
 * And the upper bound, which is the half real mail forced. A canvas is a reading column somebody designed, and mail
 * templates declare theirs in a narrow, well-known range: `<table width="600">` above all, with 624, 640, 700 and 800
 * making up nearly all the rest — nothing designed for mail is wider, because it would side-scroll in every client.
 * What IS wider is markup that was never a mail design: the case that found this was two ordinary business replies
 * classified rigid on a single `<div style="width:1578px">` of pasted WooCommerce admin HTML — no design to preserve,
 * and the rigid path rendered the sender's actual sentences at about 0.4, precisely the "shrunk until it cannot be
 * read" failure the reflow class ended.
 */

/**
 * So rigidity is a BAND, not a floor: below {@link RIGID_MIN_PX} there is no canvas, above this there is no mail
 * design either, and both reflow. 1000 because the widest genuine canvas measured is 800 and a 960-grid template
 * exists; 1578 is comfortably outside either.
 */
export const RIGID_MAX_PX = 1000;

/**
 * The elements a fixed CANVAS is declared on. An `<img width="700">` is not a canvas — an
 * oversized picture caps to the column and keeps its aspect ratio, which is a reflow that
 * costs nothing — so images are deliberately absent and a mail is not called rigid for
 * carrying one.
 */
const CANVAS_TAGS = "table,tr,td,th,col,colgroup,div,center";

/** Is this a declared mail canvas — a width in the band, not a cap and not pasted debris? */
function isCanvasPx(n: number | null, table = false): boolean {
  // A table explicitly sized for at least a small phone is a layout even outside the newsletter band.
  if (table && n !== null && n >= 320 && Number.isFinite(n)) return true;
  return n !== null && n >= RIGID_MIN_PX && n <= RIGID_MAX_PX;
}

/**
 * Does a chunk of css DECLARE a canvas — any `width` / `min-width` in the band? ANY, not the widest, and that is the
 * whole reason this is a predicate rather than a number. It used to return the widest declaration and the caller
 * compared it to the floor, which reads the same on a document with one width and differently on a document with two:
 * a real 600 px newsletter with a pasted 1578 px fragment in it answered 1578, and under an upper bound that would
 * have dropped a genuine design out of the rigid class because of the debris beside it. A canvas is a thing a
 * document CONTAINS; a maximum is not the way to ask whether it does. Anchored at a declaration boundary (`;`, `{`,
 * or the start of a style attribute or of a rule's block, which is where {@link sheetsDeclare} slices), which is what
 * keeps two near-misses out: `max-width:600px` a cap, not a canvas — `-` is not a boundary, so it never matches.
 */

/**
 * `@media (max-width:620px)` a QUERY about the viewport, inside `(`, which is not a boundary either. Every responsive
 * newsletter contains one.
 */
function declaresCanvas(css: string, table = false): boolean {
  const re = /(?:^|[;{])\s*(?:min-)?width\s*:\s*(\d+(?:\.\d+)?)\s*(px|pt)\b/gi;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    const width = Number(m[1]) * (m[2]!.toLowerCase() === "pt" ? 96 / 72 : 1);
    if (isCanvasPx(width, table)) return true;
  }
  return false;
}

/** An html `width="600"` / `width="600px"` as a number. `null` for `"100%"` and for junk. */
function widthAttrPx(v: string | null): number | null {
  if (v == null) return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/.exec(v);
  return m ? Number(m[1]) : null;
}

/**
 * The frame is the exception, and rigidity is the whole test. `prose` — render as
 * {@link BodyText} over the message's TEXT part, in the app's own type — is now exactly
 * `!`{@link isRigidLayout}: one reading of one document decides {@link SanitizedMail.reflow},
 * {@link SanitizedMail.prose} and whether a frame is built at all. Most mail between people is
 * a paragraph and a sign-off, html only because every client sends html — and a sandboxed
 * iframe costs a document, a stylesheet, a measurement pass and a resize observer to draw it in
 * the SENDER's type inside a product that has its own.
 */

/**
 * Three tests were here and are gone: no picture, no background image, and a stylesheet under a length threshold.
 * Calibrated against fixtures, they do not survive real mail — the commonest message there is (a business reply with
 * a table for the quoted thread, a signature logo, and the `<style>` block a desktop client emits) failed two of them
 * and was rendered in a frame, in the sender's type, for no design that existed. They answered "did the sender's
 * client emit markup?", which is always yes, rather than "did the sender lay something out?" — and a DECLARED CANVAS
 * is the only evidence of the second: `isRigidLayout` finds a fixed width at or past {@link RIGID_MIN_PX}, and that
 * alone is a design the frame exists to render faithfully. Everything else is a letter: tables, inline images,
 * signature logos and all.
 */

/**
 * What the reader loses, said plainly: a REMOTE picture the reader consented to load is not
 * drawn by the prose path, and the render branch at the bottom hands those messages back to the
 * frame rather than letting "Show images" become a button that does nothing. `cid:` images no
 * longer cost anything either way — the walker carries them as gated image runs, so a signature
 * logo draws in the app's own typography too. Beacons are excluded from the hand-back test: a
 * beacon is not a picture — it renders as nothing, and letting one drag a letter into a frame
 * would undo this rule for a thing the reader cannot see.
 */

/**
 * The one thing this must never become: no untrusted markup STRING ever reaches a DOM sink — no
 * `dangerouslySetInnerHTML`, no `innerHTML`, no srcdoc-in-the-app-document. The `srcdoc` sandbox is where the
 * sanitizer's OUTPUT STRING renders, and "the sanitizer said it was fine, so we can inline it" is the sentence that
 * removes that boundary. What the prose class renders natively is not that string: {@link buildRichNodes} walks the
 * sanitized DOM through a second, narrower allow-list and emits DATA — text runs, bounded ints, gated hrefs — which
 * `BodyText` turns into elements it constructs itself. Sender bytes enter the app document only as React text nodes,
 * and every attribute is a value this code computed. `test/message-body-prose.test.ts` holds both halves: the
 * structure renders, and no sender markup, class, style, id or handler exists anywhere in the app's tree.
 */

/**
 * Does this document declare a fixed layout canvas wider than a reading column? Exported so the classification can be
 * watched directly against real mail rather than inferred from a rendered frame — see the reflow guards in
 * `test/message-body.test.ts` and the prose guards in `test/message-body-prose.test.ts`. It is the ONLY classifier
 * behind both. `styleText` is the sanitized document's `<style>` texts — one entry per element, the same union {@link
 * isDesignedLayout} takes — and it is read through the same rule-wise walk ({@link sheetsDeclare}): each sheet its
 * own tokenizer run, a declaration counted only inside a selector's block.
 */

/**
 * The flat declaration regex stays for inline `style` ATTRIBUTES, where a bare `width:600px` really is a declaration;
 * in a SHEET the same text outside a rule is one no browser applies, and a flat read of the sheets — joined, or even
 * one element at a time — turned ruleless fragments, comment text and string data into canvas evidence the rendered
 * document has not got. That one seam was circled repeatedly; the walk is its close.
 */
export function isRigidLayout(root: Element, styleText: string | readonly string[]): boolean {
  // Reuse the bounded selector matching used for draw hints. A wide declaration on an
  // unrelated element must not turn a prose letter with a signature table into a design.
  const tables = root.querySelectorAll("table");
  let remaining = MAX_SHEET_SUBJECTS;
  if (sheetsDeclare(styleText, (block, selector) => {
    if (declaresCanvas(block)) return true;
    if (!tables.length || remaining <= 0 || !declaresCanvas(block, true)) return false;
    for (const subject of subjectsOf(selector)) {
      if (!cheapSubject(subject)) continue;
      if (remaining-- <= 0) break;
      try {
        for (const table of tables) if (table.matches(subject)) return true;
      } catch {
        // An invalid selector draws nothing.
      }
    }
    return false;
  })) return true;
  for (const el of root.querySelectorAll(CANVAS_TAGS)) {
    const table = el.localName === "table";
    if (isCanvasPx(widthAttrPx(el.getAttribute("width")), table)) return true;
    const style = el.getAttribute("style");
    if (style && declaresCanvas(style, table)) return true;
  }
  return false;
}

/**
 * Does a chunk of css declare a RESPONSIVE canvas — a `max-width` in the same band? A
 * fixed-width newsletter used to say `<table width="600">`; the responsive successor says
 * `<table width="100%" style="max-width:600px">` and hides its fixed twin inside an
 * `<!--[if mso]>` conditional the sanitizer strips as a comment. So the only canvas declaration
 * surviving into the document this classifier reads is the `max-width`, and a rule refusing it
 * classifies precisely the best-built marketing mail as a letter — the reported defect: a real
 * marketing message (nested borderless tables, `max-width:580px` cards) walked into the prose
 * renderer, which drew a border around each nesting level of a design that draws none.
 */

/**
 * NOT part of {@link isRigidLayout}: `declaresCanvas` deliberately refuses `max-width`, and that stays right for what
 * RIGID decides — rigid mail is scale-to-fit, and a `max-width` document already reflows below its cap, so shrinking
 * it would shrink a document that fits. This predicate feeds the OTHER decision — framed versus prose — where the
 * question is not "must this be shrunk" but "did the sender lay something out": a `max-width` canvas answers yes to
 * the second and no to the first, exactly the divergence {@link SanitizedMail.prose} reserved room for. Anchored at a
 * declaration boundary like `declaresCanvas`, for the same near-miss: `@media (max-width:620px)` is a QUERY about the
 * viewport — inside `(`, not a boundary — and every responsive template contains one.
 */
function declaresResponsiveCanvas(css: string): boolean {
  const re = /(?:^|[;{])\s*max-width\s*:\s*(\d+(?:\.\d+)?)\s*px/gi;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    if (isCanvasPx(Number(m[1]))) return true;
  }
  return false;
}

/**
 * CSS comments out, in ONE forward pass — quote-aware, and linear by construction. The obvious lazy global regex
 * (comment-open, anything, comment-close) fails both of this file's standing rules at once — and its delimiters
 * cannot even be written in THIS comment without ending it, which is the trap in miniature. It is QUADRATIC on
 * hostile input: a stylesheet of repeated comment-opens that never close makes the lazy quantifier re-scan the
 * remainder from every start — the `url(` regex's failure shape (measured there at 125 KB → 6.1 s), on the same
 * render thread, reachable within the 512 KiB cap. And it is blind to STRINGS: a `content` property may hold a
 * comment-open in one quoted value and a comment-close in another, both text to CSS, and a regex that cannot know
 * that deletes every real rule between them.
 */

/**
 * So: one scan, every terminator found with `indexOf` from a position that only moves forward. A quoted string is
 * copied whole (escapes honoured); an unterminated string runs to EOF, which can only make this find FEWER canvases —
 * the safe direction, prose. An unterminated comment runs to EOF too, which is CSS Syntax's own rule for it, and is
 * also what the browser will do to whatever "rules" sit inside it — they were never live CSS, so hiding them from the
 * classifier tells no lies.
 */
/**
 * The index just past ONE CSS escape whose backslash sits at `backslash` (CSS Syntax §4.3.7):
 * one to six hex digits consume an OPTIONAL single whitespace terminator (`\r\n` counting as
 * one); any other character is consumed literally; a backslash at EOF consumes nothing more.
 * The terminator is the half a naive "skip one char" misses — `\61` ended by a line feed keeps
 * that line feed INSIDE the escape, so a scanner that surfaced it re-entered the outer scan
 * from the middle of a string.
 */
function pastCssEscape(css: string, backslash: number): number {
  let j = backslash + 1;
  if (j >= css.length) return j;
  let hex = 0;
  while (hex < 6 && j < css.length && /[0-9a-fA-F]/.test(css[j]!)) {
    j += 1;
    hex += 1;
  }
  if (hex === 0) return j + 1;
  if (css[j] === "\r" && css[j + 1] === "\n") return j + 2;
  if (css[j] === " " || css[j] === "\t" || css[j] === "\n" || css[j] === "\r" || css[j] === "\f") {
    return j + 1;
  }
  return j;
}

function stripCssComments(css: string): string {
  let out = "";
  let copied = 0;
  let i = 0;
  while (i < css.length) {
    const c = css[i];
    // A top-level escape consumes its WHOLE token ({@link pastCssEscape}) — `\'` and `\"` are
    // ident characters to CSS, not string openers, and treating one as a string swallowed
    // everything to EOF and left a live comment "inside" it for the rule scan to read as CSS.
    if (c === "\\") {
      i = pastCssEscape(css, i);
      continue;
    }
    // ── A STRING'S CONTENTS ARE DATA, AND THE CLASSIFIER VIEW BLANKS THEM ────────────────
    // Not merely SKIPPED: a preserved string can hold rule-shaped text — braces, a max-width
    // declaration, comment delimiters — and every downstream reader (the brace walk, the
    // declaration regex) would need its own string awareness to avoid reading it as CSS.
    // Emitting an EMPTY string token instead closes the whole family at one seam: no string
    // byte survives into the view the classifier reads, and a string never carries a live
    // declaration, so blanking one can never hide a real canvas. Escapes are consumed whole,
    // and CSS Syntax §4.3.5's bad-string rule ends the token at an unescaped newline (which
    // stays in the output — it was never part of the string).
    if (c === '"' || c === "'") {
      out += css.slice(copied, i) + c + c;
      let j = i + 1;
      while (j < css.length && css[j] !== c && css[j] !== "\n" && css[j] !== "\r" && css[j] !== "\f") {
        if (css[j] === "\\") { j = pastCssEscape(css, j); continue; }
        j += 1;
      }
      i = j < css.length && css[j] === c ? j + 1 : j;
      copied = i;
      continue;
    }
    // An UNQUOTED url token is data to CSS from `url(` to its `)` — a comment-open inside one
    // is part of the url, and treating it as a comment ate every live rule up to the next
    // comment-close-lookalike in a later url. Blanked to `url()` for the string rationale
    // above: url data can hold braces too. `continuesIdent` keeps `xurl(` from matching, and
    // `@`/`#` are rejected by name: `@url(` is an at-keyword and `#url(` an id selector, whose
    // parenthesised text is ordinary CSS the comment rules still govern. The QUOTED form —
    // `url( "…" )` — is NOT taken here: its argument is a string the branch above blanks, and
    // between the argument and the function's `)` ordinary CSS rules apply again.
    if (
      (c === "u" || c === "U") &&
      /^url\(/i.test(css.slice(i, i + 4)) &&
      (i === 0 ||
        (!continuesIdent(css.charCodeAt(i - 1)) && css[i - 1] !== "@" && css[i - 1] !== "#"))
    ) {
      let j = i + 4;
      // ALL of CSS's whitespace — a template may break the line after `url(` before a quoted
      // argument, and a skip that only knew space/tab would misread the quoted form as
      // unquoted data and stop at a `)` inside the string.
      while (
        j < css.length &&
        (css[j] === " " || css[j] === "\t" || css[j] === "\n" || css[j] === "\r" || css[j] === "\f")
      ) j += 1;
      if (css[j] === '"' || css[j] === "'") {
        i = j; // the string branch blanks the argument; the outer scan resumes after it
        continue;
      }
      out += css.slice(copied, i) + "url(";
      while (j < css.length && css[j] !== ")") {
        if (css[j] === "\\") { j = pastCssEscape(css, j); continue; }
        j += 1;
      }
      i = j;
      copied = i;
      continue;
    }
    if (c === "/" && css[i + 1] === "*") {
      out += css.slice(copied, i) + " ";
      const close = css.indexOf("*/", i + 2);
      if (close === -1) { copied = css.length; break; }
      i = close + 2;
      copied = i;
      continue;
    }
    i += 1;
  }
  return copied === 0 ? css : out + css.slice(copied);
}

/**
 * The stylesheet half of the same question — rule-wise, because a sheet's declarations belong to selectors
 * and a canvas is a property of LAYOUT elements: `img.hero { max-width:600px }` caps a picture, and reading
 * the sheet flat would frame a letter on the strength of an image-size rule. A rule whose selector names
 * `img` as a tag token contributes nothing (`.imgwrap` is a class and does not match); a mixed list (`td,
 * img`) is skipped whole — one designed mail rendered as a letter, the pre-existing behaviour, in a shape
 * templates do not use. The rule regex cannot cross braces, so a media prelude is never read as a block.
 * Both canvas predicates read sheets through this one walk, taking the predicate as a parameter, so the two
 * scans cannot drift apart one fix at a time.
 */
/** A selector list that targets images — `img` as a TAG token; `.imgwrap` is a class and is not. */
const IMG_SELECTOR = /(?:^|[\s,>+~(])img\b/i;

/**
 * IMG as a decoded tag token — `i\6dg` spells `img` in CSS escapes and must read as it. The
 * decode PRESERVES TOKEN BOUNDARIES, which a plain decode does not: an escape decoding to a
 * letter or digit keeps its identity, so the escaped img spelling matches; any other decoded
 * character becomes a word placeholder, so an escaped combinator stays identifier data —
 * `.foo\+img` is a class named `foo+img`, and a plain decode would hand {@link IMG_SELECTOR} a
 * `+` boundary with an img tag behind it. The placeholder is a letter so a non-word character
 * after a decoded `img` cannot forge the word-boundary match.
 */
function selectsImage(selector: string): boolean {
  if (!selector.includes("\\")) return IMG_SELECTOR.test(selector);
  const preserved = selector.replace(
    /\\(?:([0-9a-fA-F]{1,6})[ \t\n\r\f]?|([^\n\r\f]))/g,
    (_m, hex: string | undefined, literal: string | undefined) => {
      let ch = "";
      if (hex === undefined) ch = literal ?? "";
      else {
        const cp = Number.parseInt(hex, 16);
        if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
          try { ch = String.fromCodePoint(cp); } catch { ch = ""; }
        }
      }
      return /^[A-Za-z0-9]$/.test(ch) ? ch : "x";
    },
  );
  return IMG_SELECTOR.test(preserved);
}

/**
 * What a rule's selector is EVIDENCE-wise, for the canvas scans:
 *   · `"live"`  — its declarations may be canvas evidence;
 *   · `"image"` — a real rule whose subject is an image: its declarations are picture sizing,
 *                 never canvas evidence, but rules NESTED in it can still resolve to live
 *                 subjects beside the image;
 *   · `"gone"`  — unmatchable (a descendant of an image, or nested in something unmatchable).
 *                 Nothing nested inside comes back: a sibling of a nonexistent element does
 *                 not exist either — reviving these was a review finding.
 */
type Evidence = "live" | "image" | "gone";

/**
 * Resolve a selector nested in an image-subject rule — per comma-alternative, resolve the
 * implicit parent and read the SUBJECT, with CSS escapes respected (`\&` is identifier data;
 * `i\6dg` decodes to the img tag). `.card` → implicit `& .card`, a descendant of an image:
 * "gone"; `& + .card` → a live canvas beside it: "live"; `+ .card` → the same with `&` implicit;
 * `& + .card &` and `& + img.hero` → subject is an image: "image". Aggregation is by
 * permissiveness: any live alternative makes the rule live, else any image-subject keeps it
 * escapable, else gone. A parent reference inside `:is()` reads as "image" — conservative.
 * Splitting respects escapes, parens and brackets.
 */
function nestedEvidence(sel: string): Evidence {
  const alternatives: string[] = [];
  {
    let depth = 0;
    let buf = "";
    for (let i = 0; i < sel.length; i += 1) {
      const ch = sel[i]!;
      if (ch === "\\") {
        const past = pastCssEscape(sel, i);
        buf += sel.slice(i, past);
        i = past - 1;
        continue;
      }
      if (ch === "(" || ch === "[") depth += 1;
      else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
      if (ch === "," && depth === 0) {
        alternatives.push(buf);
        buf = "";
        continue;
      }
      buf += ch;
    }
    alternatives.push(buf);
  }
  let best: Evidence = "gone";
  for (const raw of alternatives) {
    const alt = raw.trim();
    if (alt === "") continue;
    // Tokenize into compounds — each knowing whether it holds an UNESCAPED `&` — with the
    // combinator BEFORE each (null before the first, unless the alternative is RELATIVE and
    // leads with one).
    type Compound = { text: string; amp: boolean };
    const compounds: Compound[] = [];
    const combs: (string | null)[] = [];
    let depth = 0;
    let buf = "";
    let amp = false;
    let nextComb: string | null = null;
    let combBefore: string | null = null;
    const close = () => {
      if (buf === "") return;
      compounds.push({ text: buf, amp });
      combs.push(combBefore);
      buf = "";
      amp = false;
    };
    for (let i = 0; i < alt.length; i += 1) {
      const ch = alt[i]!;
      if (ch === "\\") {
        const past = pastCssEscape(alt, i);
        if (buf === "") { combBefore = nextComb; nextComb = null; }
        buf += alt.slice(i, past); // escape data: never a nesting token
        i = past - 1;
        continue;
      }
      if (depth > 0) {
        if (ch === "(" || ch === "[") depth += 1;
        else if (ch === ")" || ch === "]") depth -= 1;
        if (ch === "&") amp = true;
        buf += ch;
        continue;
      }
      if (ch === "(" || ch === "[") {
        depth += 1;
        if (buf === "") { combBefore = nextComb; nextComb = null; }
        buf += ch;
        continue;
      }
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f") {
        if (buf !== "") { close(); nextComb = " "; }
        continue;
      }
      if (ch === ">" || ch === "+" || ch === "~") {
        if (buf !== "") close();
        nextComb = ch;
        continue;
      }
      if (buf === "") { combBefore = nextComb; nextComb = null; }
      if (ch === "&") amp = true;
      buf += ch;
    }
    close();
    if (compounds.length === 0) continue;
    if (!compounds.some((c) => c.amp)) {
      // Implicit parent: relative nesting keeps its leading combinator; otherwise descendant.
      if (combs[0] === null) combs[0] = " ";
      compounds.unshift({ text: "&", amp: true });
      combs.unshift(null);
    }
    // Reachability first: a parent-bearing compound followed by a descendant or child
    // combinator requires an element INSIDE an image, so the whole alternative matches
    // nothing, whatever its subject says.
    let unreachable = false;
    for (let i = 0; i < compounds.length - 1; i += 1) {
      if (!compounds[i]!.amp) continue;
      const after = combs[i + 1] ?? " ";
      if (after === " " || after === ">") {
        unreachable = true;
        break;
      }
    }
    if (unreachable) continue; // "gone" — the floor best already holds
    const subject = compounds[compounds.length - 1]!;
    if (subject.amp || selectsImage(subject.text)) {
      if (best === "gone") best = "image";
      continue;
    }
    return "live";
  }
  return best;
}

function sheetsDeclare(
  styleText: string | readonly string[],
  declares: (block: string, selector: string) => boolean,
): boolean {
  // ── EACH `<style>` ELEMENT IS ITS OWN TOKENIZER RUN ─────────────────────────────────────
  // A browser ends every sheet at its own EOF: an unterminated string or comment in one
  // element cannot eat the next element's rules. A single concatenated scan CAN — one sheet
  // ending with a backslash inside an unterminated string consumed the separator and blanked
  // the following sheet's genuine canvas — and a JOIN also manufactures evidence the other way:
  // `.a{` ending one sheet and `width:600px` opening the next read as a declaration inside a
  // rule that exists in neither. So the caller hands the sheets as an ARRAY and each is
  // stripped and walked on its own. The plain-string form remains for a caller (or test)
  // holding one sheet.
  const sheets = typeof styleText === "string" ? [styleText] : styleText;
  for (const one of sheets) {
    if (oneSheetDeclares(one, declares)) return true;
  }
  return false;
}

function oneSheetDeclares(styleText: string, declares: (block: string, selector: string) => boolean): boolean {
  // Comments go FIRST, for two reasons that are both real CSS: `/* img defaults */ .card{…}`
  // would put the token `img` into the captured selector and skip a genuine canvas rule, and a
  // brace inside a comment would misalign every rule after it. See {@link stripCssComments}
  // for why this is a forward scan and not a regex.
  const sheet = stripCssComments(styleText);

  // The block structure, read the way the browser reads it: one
  // escape-aware pass keeps a stack of open blocks and, per block, its
  // DIRECT declaration text — an inner rule's width is never attributed to
  // the outer selector; the walk closes and applies open blocks at EOF as
  // the browser does, an escaped brace (`--x:\}`) is data, and a nested
  // rule leaves the outer rule's own declarations counted. PARSE-dead
  // (empty selector: dropped whole) is not EVIDENCE-skipped (an `img`-token
  // selector is real CSS; nested rules resolve by SUBJECT,
  // {@link nestedEvidence}). At-rules are transparent. Every brace read is
  // structure (strings and urls blanked, escapes stepped over). Linear.
  type Level = {
    /** May this level's own declaration text be evaluated (and under a live selector)? */
    evalDecls: boolean;
    selector: string;
    /** Browser-level: false under a parse-dead (empty-selector) rule — nothing comes back. */
    parseAlive: boolean;
    /** Evidence state — see {@link Evidence}: image scopes are escapable, gone ones are not. */
    evidence: Evidence;
    /** The level's direct declaration text, nested blocks excluded. */
    decl: string;
    /** Text since the last `;` / block boundary — the next block's selector candidate. */
    pending: string;
  };
  const stack: Level[] = [
    { evalDecls: false, selector: "", parseAlive: true, evidence: "live", decl: "", pending: "" },
  ];
  const closeTop = (): boolean => {
    const level = stack.pop()!;
    return level.evalDecls && declares(level.decl + level.pending, level.selector);
  };
  for (let j = 0; j < sheet.length; j += 1) {
    const ch = sheet[j];
    const cur = stack[stack.length - 1]!;
    if (ch === "\\") {
      const past = pastCssEscape(sheet, j);
      cur.pending += sheet.slice(j, past);
      j = past - 1;
    } else if (ch === ";") {
      cur.decl += cur.pending + ";";
      cur.pending = "";
    } else if (ch === "{") {
      const sel = cur.pending.trim();
      cur.pending = "";
      if (sel.startsWith("@")) {
        stack.push({
          evalDecls: cur.evalDecls,
          selector: cur.selector,
          parseAlive: cur.parseAlive,
          evidence: cur.evidence,
          decl: "",
          pending: "",
        });
      } else {
        const parseAlive = cur.parseAlive && sel !== "";
        const evidence: Evidence =
          cur.evidence === "live"
            ? selectsImage(sel)
              ? "image"
              : "live"
            : cur.evidence === "image"
              ? nestedEvidence(sel)
              : "gone";
        stack.push({
          evalDecls: parseAlive && evidence === "live",
          selector: sel,
          parseAlive,
          evidence,
          decl: "",
          pending: "",
        });
      }
    } else if (ch === "}") {
      if (stack.length > 1) {
        if (closeTop()) return true;
      } else {
        // A stray close at the top level is a parse error the browser skips; the text before
        // it is not a selector for anything that follows.
        cur.pending = "";
      }
    } else {
      cur.pending += ch;
    }
  }
  // End of sheet: the browser closes every block still open and applies what it holds.
  while (stack.length > 1) {
    if (closeTop()) return true;
  }
  return false;
}

/**
 * Is this mail designed — did the sender lay something out — even where no fixed canvas says so? {@link
 * isRigidLayout} caught the fixed-width half and missed two: a RESPONSIVE canvas (`max-width` in the {@link
 * RIGID_MIN_PX}–{@link RIGID_MAX_PX} band, in the sheet or on a layout element — {@link
 * declaresResponsiveCanvas}), and NESTED LAYOUT TABLES — nesting is how table layout is built, and no
 * letter-writing client emits one (Gmail quotes with `blockquote`, Outlook with a div). The costs are
 * asymmetric: designed-read-as-letter draws borders over a design that draws none (the reported defect);
 * letter-read-as-designed renders one message in the sender's type, still reflowed at the column. Exported: the
 * classification is watched against document shapes directly (`test/message-body-designed.test.ts`).
 */
export function isDesignedLayout(root: Element, styleText: string | readonly string[]): boolean {
  if (sheetsDeclare(styleText, declaresResponsiveCanvas)) return true;
  for (const el of root.querySelectorAll(CANVAS_TAGS)) {
    const style = el.getAttribute("style");
    if (style && declaresResponsiveCanvas(style)) return true;
  }
  // A wide grid needs the sender's columns even when the message also has a text part.
  if (root.querySelector("table table, tr > :is(th,td):nth-child(4)")) return true;
  if (!root.querySelector("table")) return false;

  // A notification is built from its tables and opens inside one. A letter opens with a greeting
  // above its signature, and may only put that signature or a quote in a table.
  let layoutText = 0;
  let otherText = 0;
  let opensInLayout: boolean | null = null;
  const pending: { node: Node; layout: boolean }[] = [{ node: root, layout: false }];
  while (pending.length) {
    const { node, layout } = pending.pop()!;
    if (node.nodeType === 3) {
      const length = withoutFiller(node.nodeValue ?? "").replace(/\s/g, "").length;
      if (layout) layoutText += length;
      else otherText += length;
      if (length > 0 && opensInLayout === null) opensInLayout = layout;
      continue;
    }
    const element = node as Element;
    const template =
      element.localName === "table" &&
      !element.closest("blockquote, .gmail_quote, .gmail_signature, .moz-signature, #Signature") &&
      tableKind(element) === "layout";
    // Last child first, so the walk meets the text in reading order.
    for (let child = element.lastChild; child; child = child.previousSibling) {
      if (child.nodeType === 3 || (child.nodeType === 1 && !unseen(child as Element))) {
        pending.push({ node: child, layout: layout || template });
      }
    }
  }
  return opensInLayout === true && layoutText >= otherText;
}

/** A single cell often wraps a reply or disclaimer, even when it sets its own type. */
function tableKind(table: Element): "layout" | "wrapper" | "data" {
  const role = table.getAttribute("role")?.trim().toLowerCase();
  if (role === "presentation" || role === "none") return "layout";
  if (
    role === "table" ||
    role === "grid" ||
    table.hasAttribute("data-ohmail-datatable") ||
    table.querySelector("th, caption") ||
    Number.parseInt(table.getAttribute("border") ?? "0", 10) > 0
  )
    return "data";
  if (table.matches("[width][align], [width][bgcolor]")) return "layout";
  if (table.querySelector("tr > td ~ td")) {
    return table.querySelector("td div, td p, td img") ? "layout" : "data";
  }
  return table.querySelectorAll("tr").length > 1 ? "layout" : "wrapper";
}

/** A picture this wide runs past the reading column of a small phone; logos and beacons stay well below. */
const WIDE_PICTURE_PX = 300;

/** A picture as wide as a phone sets the width of the table around it; a logo or a beacon does not. */
function hasWidePicture(root: Element): boolean {
  for (const img of root.querySelectorAll("table img")) {
    const width = widthAttrPx(img.getAttribute("width"));
    if (width !== null && width >= WIDE_PICTURE_PX) return true;
  }
  return false;
}

/** A plain white wrapper still takes the reader's dark theme. Keep a table's own palette intact. */
function hasTableColours(root: Element, sheets: readonly string[]): boolean {
  const paints = /(?:^|[;{])\s*(?:background(?:-color)?|color)\s*:/i;
  if (sheets.some(sheet => paints.test(sheet))) return true;
  for (const el of root.querySelectorAll("table, table :is([bgcolor],[color],[style])")) {
    if (el.hasAttribute("color") || paints.test(el.getAttribute("style") ?? "")) return true;
    const ground = el.getAttribute("bgcolor");
    if (ground && !/^(?:#fff(?:fff)?|white)$/i.test(ground.trim())) return true;
  }
  return false;
}

// ── the rich walker: the prose rendering's OWN allow-list ──────────────────────────────

/**
 * A second, narrower allow-list: the prose rendering has no frame — its elements live in the
 * app's own document — so this walker emits `BodyText`'s node model. The invariant: no sender
 * byte leaves except as a text run's `text`, and no sender attribute leaves at all (`href` via
 * {@link anchorFor}, `colspan` via {@link boundedSpan}; an `img` only as an
 * {@link inlineImageAdmitted}-gated src plus alt — the message's own bytes, never a fetchable url).
 * `style` stays absent ({@link RICH_SKIP}); everything else is transparent. `pre` reads as
 * literal text; `blockquote` clamps at {@link MAX_QUOTE_DEPTH}; past {@link MAX_RICH_NODES} it
 * answers `null`.
 */
export const MAX_RICH_NODES = 4096;

/** The ceiling on a parsed `colspan`/`rowspan`. Real mail tables sit far under it. */
export const MAX_TABLE_SPAN = 20;

/**
 * The ceiling on DOM NESTING the walk will follow. The node cap bounds breadth; this bounds
 * the recursion itself, because a 512 KiB html part that is nothing but `<div><div><div>…`
 * parses to ~10⁵ levels and a recursive walk of it is a stack overflow, not a letter. 256 is
 * past any real thread (Gmail nests one `blockquote` per hop) and nowhere near the stack.
 * Exceeding it poisons the budget, so the whole build refuses and the text part renders.
 */
const MAX_WALK_DEPTH = 256;

/** Elements whose CONTENT must not reach the prose — see the header above. */
const RICH_SKIP = new Set(["style"]);

/**
 * An element the prose never draws: {@link RICH_SKIP}, or one the letter hides with its own
 * `display:none` (a preheader). The style is read for this test only, never emitted.
 */
function unseen(el: Element): boolean {
  return RICH_SKIP.has(el.tagName.toLowerCase()) || hiddenByOwnStyle(el.getAttribute("style"));
}

/**
 * The ceiling on the TEXT the walk emits: one body page, the most the plain path draws in a pass.
 * The node cap bounds elements, not characters — a 511 KiB letter of 2,000 paragraphs drew an
 * 11,631-node accessibility tree, and one of a single paragraph a 523,163-character name. Past it
 * the walk refuses and the text part renders, a page at a time.
 */
export const MAX_RICH_CHARS = BODY_PAGE_CHARS;

/**
 * The walk's budget, per EMITTED node and per character of text; below zero the build is refused.
 * `own` rides with it: the message's own picture URLs, the only `blob:` srcs an image run copies.
 */
interface RichBudget { left: number; chars: number; own: ReadonlySet<string>; tone: TagHueName | null; struck: boolean; reserveImages: boolean }
function spend(b: RichBudget): boolean { return --b.left >= 0; }
/** Spend a node that carries `n` characters of the sender's text. */
function spendText(b: RichBudget, n: number): boolean {
  b.chars -= n;
  if (b.chars < 0) { poison(b); return false; }
  return spend(b);
}
/** Refuse the whole build — see {@link MAX_WALK_DEPTH} and {@link buildRichNodes}. */
function poison(b: RichBudget): void { b.left = -1; }

/** `colspan="3"` → 3; junk, absence and zero → 1; anything huge → {@link MAX_TABLE_SPAN}. */
function boundedSpan(v: string | null): number {
  const n = Number.parseInt(v ?? "", 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, MAX_TABLE_SPAN);
}

/** The sender's words in an inline run — what attribution detection and emptiness read. */
function textOfInline(nodes: InlineNode[]): string {
  let s = "";
  for (const n of nodes) {
    if (n.kind === "text") s += n.text;
    else if (n.kind === "break") s += "\n";
    // An image contributes NO words — its alt is a description, not the sender's prose, and
    // letting it count would make a logo line read as an attribution candidate.
    else if (n.kind !== "image") s += textOfInline(n.children);
  }
  return s;
}

/** A picture at ANY depth — a ticket image commonly rides inside a link or a bold run. */
function holdsImage(nodes: InlineNode[]): boolean {
  for (const n of nodes) {
    if (n.kind === "image") return true;
    if (n.kind !== "text" && n.kind !== "break" && holdsImage(n.children)) return true;
  }
  return false;
}

/**
 * A link's own words: {@link textOfInline} up to a link inside it, where it answers null — such a
 * link is named outright, and the inner one reads its own words, so each run is read once.
 */
function ownLabelOf(nodes: InlineNode[]): string | null {
  let s = "";
  for (const n of nodes) {
    if (n.kind === "link") return null;
    if (n.kind === "text") s += n.text;
    else if (n.kind === "break") s += "\n";
    else if (n.kind !== "image") {
      const inner = ownLabelOf(n.children);
      if (inner === null) return null;
      s += inner;
    }
  }
  return s;
}

/**
 * One node of inline content. Text becomes a text run; `strong`/`b`, `em`/`i`, `u` become
 * styled runs; `a` passes {@link anchorFor} or dissolves into its own label; EVERYTHING else
 * is transparent — its children are walked in place, the element is never emitted.
 */
function appendInline(node: ChildNode, out: InlineNode[], b: RichBudget, nest: number): void {
  if (b.left < 0) return;
  if (nest > MAX_WALK_DEPTH) { poison(b); return; }
  if (node.nodeType === 3 /* TEXT_NODE */) {
    const text = node.nodeValue ?? "";
    if (text.length > 0 && spendText(b, text.length)) out.push({ kind: "text", text });
    return;
  }
  if (node.nodeType !== 1 /* ELEMENT_NODE */) return;
  const el = node as Element;
  if (unseen(el)) return;
  const marks = marksOf(el);
  if (marks.length === 0) { inTone(el, b, out, (into) => appendElement(el, into, b, nest)); return; }
  let inner: InlineNode[] = [];
  inTone(el, b, inner, (into) => appendElement(el, into, b, nest));
  // A mark is a mark on words: round a picture or a line break alone it says nothing.
  if (!drawsNoWords(textOfInline(inner))) for (const kind of marks) if (spend(b)) inner = [{ kind, children: inner }];
  out.push(...inner);
}

/** The lines an element's own style asks for, "none" among them; `undefined` where it says nothing of them. */
function ownLines(el: Element): string | undefined {
  const said = (el.getAttribute("style") ?? "").matchAll(/(?:^|;)\s*text-decoration(?:-line)?\s*:([^;]*)/gi);
  return [...said].at(-1)?.[1]?.toLowerCase();
}

/** Does the element draw a line through its words: by its own style, or by its tag where the style says nothing? */
function struckThrough(el: Element): boolean {
  return /\bline-through\b/.test(ownLines(el) ?? (/^(?:s|strike|del)$/i.test(el.tagName) ? "line-through" : ""));
}

/**
 * The marks that change what the words say: a time crossed out, a raised figure (ten to the sixth is no 106), a
 * lowered one. By the element's tag or its own style, which is how word processors write them.
 */
function marksOf(el: Element): ("struck" | "raised" | "lowered")[] {
  const set = /(?:^|;)\s*vertical-align\s*:\s*(super|sub)\b/i.exec(el.getAttribute("style") ?? "")?.[1]?.toLowerCase()
    ?? /^su[pb]$/i.exec(el.tagName)?.[0].toLowerCase();
  return [
    ...(set === undefined ? [] : [set === "sub" ? "lowered" as const : "raised" as const]),
    ...(struckThrough(el) ? ["struck" as const] : []),
  ];
}

function imageSizeOf(el: Element): { width: number; height: number } | undefined {
  const width = el.getAttribute("width")?.trim() ?? "";
  const height = el.getAttribute("height")?.trim() ?? "";
  const dimension = /^[1-9]\d{0,5}$/;
  if (dimension.test(width) && dimension.test(height)) return { width: Number(width), height: Number(height) };
}

function sizeUnavailableImage(
  img: HTMLImageElement,
  size: ReturnType<typeof imageSizeOf>,
  waitsFlat: boolean,
): void {
  if (size && !img.style.aspectRatio) {
    img.setAttribute("data-ohmail-waitratio", "");
    img.style.setProperty("--ohmail-parked-ratio", `${size.width} / ${size.height}`);
  }
  if (waitsFlat && !size) img.setAttribute("data-ohmail-blockflat", "1");
}

// A loaded frame can outlive a consent change. Keep the waiting size to restore on revocation.
const drawnPictures = new WeakMap<HTMLImageElement, { src: string; flat: boolean }>();

function showPictures(doc: Document, assets: readonly BlockedAsset[], pictures?: ReadonlyMap<string, string>): void {
  for (const img of doc.querySelectorAll<HTMLImageElement>("img[data-ohmail-remote]")) {
    const asset = assets[Number(img.getAttribute("data-ohmail-remote"))];
    if (!asset || asset.via !== "img" || asset.pixel) continue;
    const src = pictures?.get(asset.url);
    const previous = drawnPictures.get(img);
    if (previous?.src === src) continue;
    // The remote proxy also accepts vector pictures. Keep those confined to image sources.
    if (src && (inlineImageAdmitted(src, NO_OWN_IMAGES) || /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/.test(src))) {
      const flat = previous?.flat ?? img.hasAttribute("data-ohmail-blockflat");
      drawnPictures.set(img, { src, flat });
      img.removeAttribute("data-ohmail-blocked");
      img.removeAttribute("data-ohmail-blockflat");
      img.removeAttribute(PARK_FLAT_ATTR);
      img.removeAttribute(DEFERRED_SRC_ATTR);
      img.setAttribute("src", src);
    } else if (previous) {
      drawnPictures.delete(img);
      img.setAttribute("src", BLANK_GIF);
      img.setAttribute("data-ohmail-blocked", "1");
      if (previous.flat) img.setAttribute("data-ohmail-blockflat", "1");
    }
  }
}

function parkDeclaredRatio(img: HTMLImageElement, size: { width: number; height: number }): void {
  const ratio = `${size.width} / ${size.height}`;
  img.setAttribute(PARK_FLAT_ATTR, "ratio");
  img.style.setProperty("--ohmail-parked-ratio", ratio);
  const deferred = img.getAttribute(DEFERRED_STYLE_ATTR);
  if (deferred !== null) img.setAttribute(DEFERRED_STYLE_ATTR, `${deferred};--ohmail-parked-ratio:${ratio}`);
}

/** The picture's name as already sanitized, or null when the sender named it nowhere. */
function proseNameOf(el: Element, richName = false): string | null {
  const alt = el.getAttribute("alt");
  if (alt !== null && !(richName && alt.trim() === "")) return alt;
  const role = (el.getAttribute("role") ?? "").trim().toLowerCase();
  if (role === "none" || role === "presentation") return "";
  if (el.getAttribute("aria-hidden") === "true") return "";
  const label = (el.getAttribute("aria-label") ?? "").trim();
  if (label !== "") return label;
  if (alt !== null) return alt;
  const title = (el.getAttribute("title") ?? "").trim();
  if (title !== "") return title;
  return null;
}

/** One element of inline content, in the ink {@link appendInline} settled. */
function appendElement(el: Element, out: InlineNode[], b: RichBudget, nest: number): void {
  const tag = el.tagName.toLowerCase();
  if (tag === "img") {
    // AN EMBEDDED PICTURE, ALREADY RESOLVED — the walk runs on the post-passed document, so a
    // `cid:` image the resolve step could serve carries its gated URL here and every
    // other image (unresolved cid, blocked remote, beacon) carries {@link BLANK_GIF}, which is
    // itself a raster data: URI and is therefore excluded BY NAME, or every blanked box would
    // spend budget on an invisible 1×1. The src is copied, never composed; `BodyText` re-tests
    // {@link inlineImageAdmitted} at the element write — one gate, both sinks.
    const src = el.getAttribute("src") ?? "";
    const pending = el.getAttribute("data-ohmail-embedded") === "pending";
    if ((pending || (src !== BLANK_GIF && inlineImageAdmitted(src, b.own))) && spend(b)) {
      out.push({
        kind: "image", src: pending ? null : src, alt: proseNameOf(el, true) ?? "",
        ...(b.reserveImages && { size: imageSizeOf(el) }),
      });
    }
    return;
  }
  if (tag === "br") { if (spend(b)) out.push({ kind: "break" }); return; }
  if (tag === "strong" || tag === "b") {
    if (spend(b)) out.push({ kind: "strong", children: inlineOf(el, b, nest) });
    return;
  }
  if (tag === "em" || tag === "i") {
    if (spend(b)) out.push({ kind: "em", children: inlineOf(el, b, nest) });
    return;
  }
  if (tag === "u" || (tag === "ins" && /\bunderline\b/.test(ownLines(el) ?? "underline"))) {
    if (spend(b)) out.push({ kind: "underline", children: inlineOf(el, b, nest) });
    return;
  }
  if (tag === "code") {
    // Literal characters INSIDE a sentence — a path, a header name, a flag. The block form is
    // `pre` (usually wrapping one of these), and the block walk claims it before this function
    // is ever reached, so a `pre > code` becomes one preformatted block and not a code run
    // inside a paragraph.
    if (spend(b)) out.push({ kind: "code", children: inlineOf(el, b, nest) });
    return;
  }
  if (tag === "a") {
    /**
     * One gate, the same one the plain-text path trusts: `anchorFor` re-parses the href and
     * answers with a URL it constructed or `null` — and null is the DEFAULT branch: the label
     * stays as text, exactly as the sender wrote it, with no anchor. That covers
     * relative hrefs and hrefs the post-pass removed. A mailto becomes a Write button. The label is the sender's — the property the plain path's
     * label≡href construction never had to defend — so the disagreement check rides along: a
     * label naming another host gets the destination's host printed beside it.
     */
    // A marked link asked about in the page holds its address in {@link ASK_ATTR} alone.
    const raw = (el.getAttribute("href") ?? el.getAttribute(ASK_ATTR) ?? "").trim();
    const gate = anchorFor(raw);
    const children = inlineOf(el, b, nest);
    if (mailtoTargetOf(raw)) {
      if (spend(b)) out.push({ kind: "write", href: raw, children });
      return;
    }
    if (gate !== null) uninked(children); // a link draws in the link's colour
    if (gate === null) { out.push(...children); return; }
    const host = hostOfUrl(gate.href);
    if (spend(b)) {
      // The label as drawn: hidden words must not stand in for the host.
      const own = ownLabelOf(children);
      out.push({
        kind: "link",
        href: gate.href,
        host,
        elsewhere: own === null || textDisagreesWithHref(own, host),
        children,
      });
    }
    return;
  }
  // Transparent: `span`, `font`, and any block the sender nested mid-line. Words flow on.
  for (const child of el.childNodes) appendInline(child, out, b, nest + 1);
}

/**
 * The literal text of a `pre` subtree — the one place this walker reads a
 * subtree as a string, and deliberately NOT `el.textContent`:
 * {@link RICH_SKIP} (textContent would fold a `<style>`'s stylesheet into
 * the snippet as if the sender typed it — that rule holds inside a `pre`
 * too), and `<br>` (inside preformatted text a br is a line the sender
 * drew, and textContent silently joins two lines of a stack trace). The
 * result is only ever sender BYTES, never markup: one React text node.
 */
function preTextOf(node: ChildNode, b: RichBudget, nest: number): string {
  if (nest > MAX_WALK_DEPTH) { poison(b); return ""; }
  if (node.nodeType === 3 /* TEXT_NODE */) return node.nodeValue ?? "";
  if (node.nodeType !== 1 /* ELEMENT_NODE */) return "";
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (unseen(el)) return "";
  if (tag === "br") return "\n";
  if (tag === "img") return proseNameOf(el) ?? "";
  let s = "";
  for (const child of el.childNodes) s += preTextOf(child, b, nest + 1);
  return s;
}

function inlineOf(el: Element, b: RichBudget, nest: number): InlineNode[] {
  const out: InlineNode[] = [];
  for (const child of el.childNodes) appendInline(child, out, b, nest + 1);
  return out;
}

/* ── the writer's ink: a coloured answer keeps its colour, as one of the palette's inks ────── */

/** The palette's inks by their hue on the OKLCH wheel (`packages/tokens`, the tag hues). */
const INK_HUES: ReadonlyArray<readonly [TagHueName, number]> = [
  ["rosewood", 25], ["ochre", 78], ["olive", 112], ["moss", 150], ["verdigris", 182],
  ["denim", 214], ["indigo", 250], ["iris", 288], ["mulberry", 320], ["heather", 352],
];

/** Below this OKLCH chroma a colour is a black, a grey or a near one: the reader's own ink. */
const INK_CHROMA = 0.06;

/** The colour words clients write ink in that {@link parseCssColor} leaves to the paper's list. */
const INK_NAMES: Record<string, string> = {
  red: "#ff0000", darkred: "#8b0000", maroon: "#800000", orange: "#ffa500", green: "#008000",
  darkgreen: "#006400", olive: "#808000", teal: "#008080", blue: "#0000ff", darkblue: "#00008b",
  purple: "#800080", fuchsia: "#ff00ff", magenta: "#ff00ff",
};

/** An opaque colour's ink: the palette hue nearest its own, or `null` for a colourless one. */
export function inkToneOf(c: Rgb): TagHueName | null {
  const lin = (v: number): number => {
    const x = Math.min(Math.max(v, 0), 255) / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  const r = lin(c.r), g = lin(c.g), bl = lin(c.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  if (Math.hypot(a, b) < INK_CHROMA) return null;
  const hue = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  const off = (h: number): number => Math.min(Math.abs(hue - h), 360 - Math.abs(hue - h));
  return INK_HUES.reduce((best, x) => (off(x[1]) < off(best[1]) ? x : best))[0];
}

/** The ink an element's own colour asks for — `null` for a colourless one — or `undefined`: it states none. */
function ownTone(el: Element): TagHueName | null | undefined {
  const fromStyle = /(?:^|;)\s*color\s*:\s*([^;!]+)/i.exec(el.getAttribute("style") ?? "")?.[1];
  const said = (fromStyle ?? (el.tagName.toLowerCase() === "font" ? el.getAttribute("color") : null))?.trim().toLowerCase();
  if (!said) return undefined;
  const c = parseCssColor(INK_NAMES[said] ?? said);
  return c === null || c.a < 0.5 ? undefined : inkToneOf(c);
}

/** The ink inside `el`, given the ink around it. */
function nextTone(el: Element, around: TagHueName | null): TagHueName | null {
  const own = ownTone(el);
  return own === undefined ? around : own;
}

/** Emit `el` through `emit`, in its own ink when that differs from the ink around it. */
function inTone(el: Element, b: RichBudget, out: InlineNode[], emit: (into: InlineNode[]) => void): void {
  const around = b.tone;
  const tone = nextTone(el, around);
  if (tone === around) { emit(out); return; }
  const inner: InlineNode[] = [];
  b.tone = tone;
  emit(inner);
  b.tone = around;
  if (inner.length > 0 && spend(b)) out.push({ kind: "ink", tone: tone ?? "plain", children: inner });
}

/** A whole block's words with the line its own element draws through them. */
function struckIn(struck: boolean, children: InlineNode[], b: RichBudget): InlineNode[] {
  return struck && spend(b) ? [{ kind: "struck", children }] : children;
}

/** Take the ink off a run, in place: a link draws in the link's own colour. */
function uninked(nodes: InlineNode[]): void {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.kind === "ink") { nodes.splice(i, 1, ...n.children); i -= 1; }
    else if (n.kind !== "text" && n.kind !== "break" && n.kind !== "image") uninked(n.children);
  }
}

/**
 * A COLOUR CARRIES MEANING WHERE IT MARKS PART OF THE TEXT. Within one scope — the letter's own
 * level, or one quote — words all in one ink are the writer's ink, not an answer, and draw in the
 * reader's; each quote is its own scope.
 */
function quietWholeInk(nodes: BodyNode[]): BodyNode[] {
  const inks = new Set<string | null>();
  const tally = (ns: InlineNode[], tone: string | null): void => {
    for (const n of ns) {
      if (n.kind === "text") { if (n.text.trim() !== "") inks.add(tone); }
      else if (n.kind === "ink") tally(n.children, n.tone === "plain" ? null : n.tone);
      else if (n.kind !== "break" && n.kind !== "image") tally(n.children, tone);
    }
  };
  const blocks = (ns: BodyNode[], visit: (inline: InlineNode[]) => void): void => {
    for (const n of ns) {
      if (n.kind === "rich" || n.kind === "heading") visit(n.children);
      else if (n.kind === "list") for (const item of n.items) blocks(item, visit);
      else if (n.kind === "table") for (const row of n.rows) for (const cell of row.cells) blocks(cell.children, visit);
    }
  };
  blocks(nodes, (inline) => tally(inline, null));
  if (inks.size === 1 && !inks.has(null)) blocks(nodes, uninked);
  for (const n of nodes) if (n.kind === "quote") n.children = quietWholeInk(n.children);
  return nodes;
}

/**
 * A list the sender counted in letters or Roman numbers: "see b)" needs a b. Read off its first item, where Google
 * Docs writes it, then off the list, each by its own style before its `type`.
 */
function listLetters(list: Element): ListNode["letters"] {
  for (const el of [list.querySelector(":scope > li"), list]) {
    const style = /(?:^|;)\s*list-style(?:-type)?\s*:\s*([^;]+)/i.exec(el?.getAttribute("style") ?? "")?.[1];
    if (style !== undefined) {
      const [, size, script] = /\b(lower|upper)-(alpha|latin|roman)\b/i.exec(style.toLowerCase()) ?? [];
      if (size === undefined) return undefined;
      return script === "roman" ? (size === "lower" ? "i" : "I") : size === "lower" ? "a" : "A";
    }
    const type = (el?.getAttribute("type") ?? "").trim();
    if (type === "a" || type === "A" || type === "i" || type === "I") return type;
  }
  return undefined;
}

/** The tags the BLOCK walk handles by name. Anything else is a transparent block. */
const RICH_INLINE = new Set(["br", "img", "strong", "b", "em", "i", "u", "a", "span", "font",
  "abbr", "acronym", "bdi", "bdo", "big", "cite", "code", "data", "dfn", "del", "ins",
  "kbd", "label", "mark", "q", "rp", "rt", "ruby", "s", "samp", "small", "strike",
  "sub", "sup", "time", "tt", "var", "wbr"]);

/**
 * The containers whose direct runs are PARAGRAPHS. Everything else — `div` above all, but also
 * `body`, `blockquote`, `td`, `center`, `section` — contains LINES.
 *
 * A `<p>` is the sender saying "paragraph" in the only word the format has for it. A list item is
 * here because the list's own sheet is what spaces items (`.msg-list .msg-p`), and taking that
 * away would tighten every list to answer a question about divs.
 */
const RICH_PARAGRAPH_CONTAINERS = new Set(["p", "li"]);

/**
 * The block walk: accumulate inline content into a run, flush at every block boundary, emit the
 * structural kinds by name. Mail clients compose a letter as one `<div>` PER LINE, with
 * `<div><br></div>` where the writer pressed return twice, so spacing every run as a paragraph put
 * a blank line between every line while the writer's own blank lines vanished — wrong both ways at
 * once. Two rules, each the other's answer: the CONTAINER decides the spacing ({@link
 * RICH_PARAGRAPH_CONTAINERS}), a div being a line; and a wordless run is dropped ONLY when pure
 * whitespace, since one carrying a `br` is a blank line somebody wrote and survives as exactly one
 * empty line.
 */
function blocksOf(
  container: Element, depth: number, b: RichBudget, nest: number,
  nodes: Iterable<ChildNode> = container.childNodes,
): BodyNode[] {
  if (nest > MAX_WALK_DEPTH) { poison(b); return []; }
  const out: BodyNode[] = [];
  let run: InlineNode[] = [];
  const spacing: RichParagraphNode["spacing"] =
    RICH_PARAGRAPH_CONTAINERS.has(container.tagName.toLowerCase()) ? "paragraph" : "line";
  // Word uses paragraphs for individual lines, as do editors that explicitly clear the margin.
  const paragraphBreak = container.localName === "p"
    && !/(^|\s)(x_)*Mso/.test(container.className)
    && parseFloat((container as HTMLElement).style.marginBottom) !== 0;
  /** The ink this container's runs are drawn in; a run's own spans are read against it. */
  const tone = b.tone;
  const struck = b.struck;
  const flush = (): void => {
    if (run.length === 0) return;
    const children = run;
    run = [];
    const drawn = textOfInline(children);
    const words = drawn.trim();
    if (drawsNoWords(drawn)) {
      // A wordless run survives only when a person put something in it: a `br` is an empty line
      // the sender wrote (never the whitespace between two of a builder's divs), and an `image`
      // is a picture standing on its own line — the signature logo's usual shape, and one a
      // link or bold run may wrap. Spent from the budget like any other node, so
      // `"<div><br></div>".repeat(100000)` stays bounded.
      const blankLine = (container.localName === "p" || (container.localName === "div" && !words)) && drawn.includes("\u00a0");
      const picture = holdsImage(children);
      if ((blankLine || picture || children.some((n) => n.kind === "break")) && spend(b)) {
        const blank = !picture;
        out.push({
          kind: "rich",
          attribution: false,
          spacing: "line",
          ...(blank ? { blank } : paragraphBreak ? { paragraphBreak } : {}),
          children,
        });
      }
      return;
    }
    if (spend(b)) {
      const para: RichParagraphNode = {
        kind: "rich",
        ...(paragraphBreak ? { paragraphBreak } : {}),
        attribution: isAttribution(words),
        spacing,
        children: struckIn(struck, tone !== null && spend(b) ? [{ kind: "ink", tone, children }] : children, b),
      };
      out.push(para);
    }
  };

  for (const node of nodes) {
    if (b.left < 0) break;
    if (node.nodeType !== 1 /* ELEMENT_NODE */) { appendInline(node, run, b, nest + 1); continue; }
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (unseen(el)) continue;
    if (RICH_INLINE.has(tag)) { appendInline(node, run, b, nest + 1); continue; }

    flush();
    const prevTone = b.tone;
    const prevStruck = b.struck;
    b.tone = nextTone(el, b.tone);
    b.struck ||= struckThrough(el);
    if (tag === "blockquote") {
      // The clamp is the SAME semantic as the text path's: past MAX_QUOTE_DEPTH the words
      // survive at the deepest level and only the wrapper count is capped.
      const children = blocksOf(el, Math.min(depth + 1, MAX_QUOTE_DEPTH), b, nest + 1);
      if (depth >= MAX_QUOTE_DEPTH) out.push(...children);
      else if (children.length > 0 && spend(b)) {
        const quote: QuoteNode = { kind: "quote", depth: depth + 1, children };
        out.push(quote);
      }
    } else if (tag === "ul" || tag === "ol") {
      const items: BodyNode[][] = [];
      // Words written beside the items, not inside them: a list item's sheet spaces them, but a
      // stray "Gate 4" between two `<li>` is still the sender's prose and must not vanish.
      let loose: InlineNode[] = [];
      // A numbered list keeps its steps' numbers: loose blocks join the item before them, or —
      // with none before — go ahead of the list rather than stealing step one.
      // A sender's list without a single `<li>` numbers its blocks themselves.
      const numbered = tag === "ol" && [...el.children].some((child) => child.tagName.toLowerCase() === "li");
      // The sender's own step numbers, read where the DOM parsed them: the list's start and each
      // item's value. A value with no leading integer is refused — the DOM getter alone turns
      // junk into a zero restart.
      const stepStart = tag === "ol" && el.hasAttribute("start") ? (el as HTMLOListElement).start : undefined;
      const itemValues: (number | undefined)[] = [];
      const noteValue = (li: HTMLLIElement): void => {
        const written = /^\s*([-+]?\d+)/.exec(li.getAttribute("value") ?? "");
        // Beyond 32 bits the browser reads no value either: the count goes on.
        if (written !== null && Math.abs(Number(written[1])) <= 0x7fffffff) itemValues[items.length] = Number(written[1]);
      };
      const placeLoose = (blocks: BodyNode[], belongs = tag === "ol"): void => {
        if (belongs) {
          const last = items.at(-1);
          if (last !== undefined) last.push(...blocks);
          else out.push(...blocks);
        } else {
          items.push(blocks);
        }
      };
      const flushLoose = (): void => {
        if (loose.length === 0) return;
        const children = loose;
        loose = [];
        if (drawsNoWords(textOfInline(children)) || !spend(b)) return;
        placeLoose([{ kind: "rich", attribution: false, spacing: "line", children }]);
      };
      for (const child of el.childNodes) {
        if (b.left < 0) break;
        if (child.nodeType === 3 /* TEXT_NODE */) {
          // The line breaks between items are no words: they take nothing of the letter's budget.
          if (/\S/.test(child.nodeValue ?? "")) appendInline(child, loose, b, nest + 1);
          continue;
        }
        if (child.nodeType !== 1 /* ELEMENT_NODE */) continue;
        flushLoose();
        const item = child as Element;
        if (unseen(item)) continue;
        // A list written straight into a list, as Outlook, Gmail and Google Docs write a second level, is the item's above.
        if (/^[ou]l$/i.test(item.tagName)) {
          const inner = blocksOf(el, depth, b, nest + 1, [item]);
          if (inner.length > 0) placeLoose(inner, true);
          continue;
        }
        const { struck, tone } = b;
        b.struck ||= struckThrough(item);
        b.tone = nextTone(item, tone);
        const blocks = blocksOf(item, depth, b, nest + 1);
        Object.assign(b, { struck, tone });
        if (blocks.length === 0) continue;
        // Only real `<li>` blocks start a numbered step; anything else between them stays loose.
        if (numbered && item.tagName.toLowerCase() !== "li") placeLoose(blocks);
        else {
          if (tag === "ol" && item.tagName.toLowerCase() === "li") noteValue(item as HTMLLIElement);
          items.push(blocks);
        }
      }
      flushLoose();
      if (items.length > 0 && spend(b)) {
        const { marginTop, marginBottom } = (el as HTMLElement).style;
        const compact = parseFloat(marginTop) === 0 && parseFloat(marginBottom) === 0;
        const letters = tag === "ol" ? listLetters(el) : undefined;
        const numbering = {
          ...(stepStart !== undefined ? { start: stepStart } : {}), ...(itemValues.length > 0 ? { itemValues } : {}),
          ...(letters !== undefined ? { letters } : {}),
        };
        out.push({ kind: "list", ordered: tag === "ol", ...(compact ? { compact } : {}), items, ...numbering });
      }
    } else if (tag === "pre") {
      // THE ONE BLOCK WHOSE WHITESPACE IS CONTENT. Everywhere else in this walk the sender's
      // spacing is noise between elements; in a `pre` the indentation IS the structure, so the
      // subtree is read as literal text (see {@link preTextOf}) and handed to `BodyText` as a
      // string it renders in a container that scrolls. A `pre` of nothing but whitespace is the
      // same non-content a blank paragraph is, and is dropped for the same reason.
      let text = "";
      for (const child of el.childNodes) text += preTextOf(child, b, nest + 1);
      if (!drawsNoWords(text) && spendText(b, text.length)) out.push({ kind: "pre", text });
    } else if (tag === "table") {
      tableOf(el, depth, b, out, nest + 1);
    } else if (tag === "hr") {
      if (spend(b)) out.push({ kind: "rule" });
    } else if (/^h[1-6]$/.test(tag)) {
      const children = inlineOf(el, b, nest);
      // A heading holding a picture is content even with no words: keep it, like a paragraph does.
      if ((!drawsNoWords(textOfInline(children)) || holdsImage(children)) && spend(b)) {
        out.push({
          kind: "heading",
          level: Number(tag[1]) as 1 | 2 | 3 | 4 | 5 | 6,
          children: struckIn(b.struck, b.tone !== null && spend(b) ? [{ kind: "ink", tone: b.tone, children }] : children, b),
        });
      }
    } else {
      // `p`, `div`, and every unhandled block container (`center`, `section`, an orphaned
      // `td`): a block boundary whose content is walked in place. Which of them SPACES its
      // content is the recursion's own question — `RICH_PARAGRAPH_CONTAINERS`, read from the
      // element it is about to walk.
      out.push(...blocksOf(el, depth, b, nest + 1));
    }
    b.tone = prevTone;
    b.struck = prevStruck;
  }
  flush();
  return out;
}

/**
 * Rows from wherever the parser put them — direct `tr` children and the ones inside
 * `thead`/`tbody`/`tfoot` — in table reading order: head, then the body children as written,
 * then foot, even when the exporter wrote the footer before the body. A `caption`'s words land as a paragraph
 * above the table rather than being dropped. Cells carry {@link boundedSpan} ints and their
 * own block children, so a nested table nests instead of flattening into its parent.
 */
function tableOf(el: Element, depth: number, b: RichBudget, out: BodyNode[], nest: number): void {
  const rows: TableRowNode[] = [];
  const addRow = (tr: Element, grouped: boolean): void => {
    const cells: TableCellNode[] = [];
    for (const c of tr.children) {
      if (b.left < 0) break;
      const tag = c.tagName.toLowerCase();
      if ((tag !== "td" && tag !== "th") || unseen(c)) continue;
      if (!spend(b)) break;
      const prevTone = b.tone;
      const prevStruck = b.struck;
      b.tone = nextTone(c, b.tone);
      b.struck ||= struckThrough(tr) || struckThrough(c);
      // rowspan="0" in a grouped row means "to the end of this group" — held as 0 here,
      // resolved once the group's rows are all in (see the walk below); a positive span
      // is clipped to the group's end there too, so a cell never borrows the next group.
      const rowspan = c.getAttribute("rowspan") ?? "";
      const zeroSpan = grouped && /^0+$/.test(rowspan.trim());
      cells.push({
        header: tag === "th",
        colSpan: boundedSpan(c.getAttribute("colspan")),
        rowSpan: zeroSpan ? 0 : boundedSpan(rowspan),
        children: blocksOf(c, depth, b, nest + 1),
      });
      b.tone = prevTone;
      b.struck = prevStruck;
    }
    if (cells.length > 0 && spend(b)) rows.push({ cells });
  };
  const head: Element[] = [];
  const middle: Element[] = [];
  const foot: Element[] = [];
  for (const child of el.children) {
    const tag = child.tagName.toLowerCase();
    if (tag === "thead") head.push(child);
    else if (tag === "tfoot") foot.push(child);
    else middle.push(child);
  }
  for (const child of [...head, ...middle, ...foot]) {
    if (b.left < 0) break;
    if (unseen(child)) continue;
    const tag = child.tagName.toLowerCase();
    if (tag === "tr") addRow(child, false);
    else if (tag === "thead" || tag === "tbody" || tag === "tfoot") {
      const from = rows.length;
      for (const tr of child.children) {
        if (tr.tagName.toLowerCase() === "tr" && !unseen(tr)) addRow(tr, true);
      }
      for (let i = from; i < rows.length; i++) {
        const left = rows.length - i;
        for (const cell of rows[i]!.cells) {
          cell.rowSpan = Math.min(cell.rowSpan || MAX_TABLE_SPAN, left);
        }
      }
    } else if (tag === "caption") {
      out.push(...blocksOf(child, depth, b, nest + 1));
    }
  }
  if (rows.length === 1 && tableKind(el) === "wrapper") {
    out.push(...rows[0]!.cells[0]!.children);
  } else if (rows.length > 0 && spend(b)) out.push({ kind: "table", rows });
}

/**
 * The walker's whole answer for one sanitized document: the node tree, or `null` when the
 * mail holds no usable structure or wants more than {@link MAX_RICH_NODES} of it. `null`
 * means "render the text part", which is the rendering every prose message had before this
 * walker existed — the fallback is the previous behaviour, not a degraded one.
 */
export function buildRichNodes(root: Element, own: ReadonlySet<string> = NO_OWN_IMAGES, reserveImages = false): BodyNode[] | null {
  const nodes = buildRichNodesOf(root, own, reserveImages);
  return nodes !== null && nodes.length > 0 ? nodes : null;
}

/** The walk of one side of a folded body's cut: empty when it holds nothing, `null` past the budget. */
function buildRichNodesOf(root: Element, own: ReadonlySet<string>, reserveImages: boolean): BodyNode[] | null {
  const b: RichBudget = { left: MAX_RICH_NODES, chars: MAX_RICH_CHARS, own, tone: null, struck: false, reserveImages };
  const nodes = blocksOf(root, 0, b, 0);
  return b.left < 0 ? null : quietWholeInk(nodes);
}

/**
 * The quoted-history reading of an html part the reader will not render (past its parse budget),
 * for the text part that renders instead: read under the detector's own bounds, never sanitized for
 * display. Past those bounds the answer is "unread" and the text folds only `>` runs.
 */
export function unrenderedHtmlVerdict(html: string, subject?: string | null, envelope?: QuotedHint["envelope"]): QuotedVerdict {
  if (html.length > QUOTED_HISTORY_LIMITS.chars || !treeWithin(html, { elements: QUOTED_HISTORY_LIMITS.nodes }).fits) return "unread";
  const doc = new DOMParser().parseFromString(html, "text/html");
  const sheets = [...doc.head.querySelectorAll("style")].map((el) => el.textContent ?? "");
  return quotedHistoryVerdictOfHtml(doc.body as unknown as QuotedDomNode, quotedDomTree, { sheets, subject, envelope });
}

export interface SanitizeOptions {
  /** Reserve image space while the conversation reader is waiting for a picture. */
  reserveImages?: boolean;
  /** An active part door reserves unresolved pictures until its fetch finishes. */
  settledCids?: ReadonlySet<string>;
  /**
   * How to reach a remote image, or `null` for "you may not". `null` is the default and the
   * only value the product ships today; see the header for why the consent path waits on a
   * route. A function here rewrites every blocked url through it instead of blanking it —
   * which is the ONLY way an image may ever load, because it is what keeps the sender from
   * seeing the reader's address.
   */
  imageProxy?: (((url: string) => string) & { resolveImage?: ResolveImage }) | null;
  /**
   * The message's own embedded images: `contentId → URL`, from the part's own bytes
   * (`OhmailEngine.loadInlineImages`) — its object URL on a browser door, which the frame loads
   * in-process (`img-src blob:`, no host), else a `data:` URI. A `cid:` `<img>` whose Content-ID
   * is here renders in place; one that is not stays blanked and is reported in {@link
   * SanitizedMail.cids}. The values are still not trusted: {@link inlineImageAdmitted} gates
   * every one at the point of use, so a caller wired to something other than the engine cannot
   * smuggle a `javascript:`, a `data:text/html` or a preview-scheme URL into a src through this map.
   */
  cidImages?: ReadonlyMap<string, string> | null;
  /**
   * REMOTE PICTURES ALREADY FETCHED, as `data:` URIs keyed by the sender's own url.
   *
   * The door that has no ORIGIN — the desktop, whose engine is reached over a pipe — cannot be
   * named in an `<img src>`, so its pictures arrive the way `cid:` parts do: fetched through the
   * same image proxy (SSRF-gated, pixel-refusing) and handed here as bytes. `img-src data:` has
   * always been in the frame's policy, so this adds NO source to it. It does not lift the pixel
   * override: a classified beacon is never fetched, so it is never in this map, and one that
   * somehow carried it would still lose to `pixel` below.
   */
  resolvedRemoteImages?: ReadonlyMap<string, string> | null;
  /**
   * MAY A TRACKING PIXEL TAKE THE PROXY TOO? `false` — the default, and the only value this file
   * ever assumed until the account switch existed (mail 0072) — keeps `pixel` overriding `proxy`:
   * a beacon is blanked whatever else loads. `true` hands a classified pixel to {@link imageProxy}
   * like any picture. It is a modifier ON the proxy, never a source of one: with `imageProxy` null
   * nothing loads in either position, so a client with no proxy cannot leak by setting it.
   */
  loadPixels?: boolean;
  /**
   * Read the body's quoted history too ({@link SanitizedMail.fold}). `false` by default: only the
   * reader that draws the toggle asks for it.
   */
  history?: boolean;
  /** The message's subject, read with {@link history}: a forward's prefix keeps the forwarded message open. */
  subject?: string | null;
  envelope?: QuotedHint["envelope"];
  /** The frame the letter is drawn in: the sender's conditions are decided for its width ({@link LETTER_FRAME_DEFAULT_PX} unnamed). */
  frame?: LetterFrame;
  /**
   * The page asks before a marked link opens, in a tab of its own (`link-ask.ts`): such a link
   * loses its `href` and keeps its address in `data-ohmail-ask` until the frame is armed. `false`
   * by default; the desktop asks in its own window and keeps the `href`.
   */
  askInPage?: boolean;
}

export interface SanitizedMail {
  /** The body markup, ready to be put in a frame. Never stored, never sent anywhere. */
  html: string;
  /** Every remote resource the sender named and we refused. */
  blocked: BlockedAsset[];
  /**
   * Remote STYLESHEETS, kept apart from {@link blocked} rather than mixed into it.
   *
   * `blocked` is what the "Show images" affordance would load; a sheet can never be loaded
   * through an image proxy, so an entry there would make that button lie about what it does.
   * It is still counted and still said, because an `@import`-only newsletter arrives unstyled
   * and a reader with no sentence to read has been failed twice.
   */
  sheets: string[];
  /**
   * IS THIS MAIL WORTH INVERTING? The one input to dark viewing, decided from the document
   * — see `letterPaperOf`. `true` for mail that is effectively light (including
   * the common case of a mail that declares no background at all); `false` for mail a sender
   * already drew dark, which the filter must leave alone or it turns white.
   *
   * It is a property of the SANITIZED mail rather than a separate pass over the raw html so
   * that the answer is about the document the frame will actually build.
   */
  light: boolean;
  /**
   * MAY THIS MAIL BE LAID OUT AT THE COLUMN'S WIDTH INSTEAD OF SHRUNK TO IT? The one input to
   * the reflow path — see {@link isRigidLayout} for the rule and for why there are two classes.
   *
   * `true` for mail that declares no fixed canvas, which is most mail. `false` for the
   * fixed-width newsletter grid, which keeps the scale-to-fit it has always had.
   *
   * It travels with the sanitized result for the same reason {@link light} does: it is a
   * reading of THIS document, and the component would otherwise have to re-parse the html.
   */
  reflow: boolean;
  /** Tables with their own grid need the frame's intrinsic width, including fluid outer wrappers. */
  tableCanvas?: boolean;
  /** Keep the sender's foreground and background together when the reader is dark. */
  tableColours?: boolean;
  /**
   * Is this a letter rather than a layout? The one input to the frameless path. `true` means the
   * component may skip the iframe and render in the app's own type — {@link rich} when the walker
   * produced it, the text part otherwise. It never means the sanitized html string may be inlined:
   * this flag chooses between two SAFE renderings. No longer equal to {@link reflow}: `reflow`
   * means "no FIXED canvas" (the only mail that must scale-to-fit); `prose` means "no design at
   * all" — a responsive canvas or a nested layout grid ({@link isDesignedLayout}) keeps its frame,
   * reflowed at the column, because the app's table typography would draw a border around every
   * layout cell of a design that draws none.
   */
  prose: boolean;
  /**
   * THE NATIVE RICH RENDERING of a prose mail — {@link buildRichNodes}' walk of the sanitized
   * document, or `null`. `null` on a rigid mail (the frame renders it), on a walk past
   * {@link MAX_RICH_NODES}, and on a document with no usable structure; in every `null` case
   * the prose path renders the TEXT PART, which is what it always rendered. It is DATA, not
   * markup: text runs and constructed attributes, rendered by `BodyText` element by element —
   * the serialized {@link html} string never reaches the app document on any path.
   */
  rich: BodyNode[] | null;
  /**
   * The paper {@link light} was decided from, or `null` when the mail declared none. Carried
   * for the tests and for anyone debugging a message that inverted when it should not have;
   * nothing in the render path reads it.
   */
  background: Rgb | null;
  /** The paper the frame is painted with; `null` keeps the frame's own light sheet. */
  paper?: Rgb | null;
  /** The sender’s full-page ground when it accompanies a designed layout. */
  canvasPaper?: Rgb | null;
  /** The ink the frame sets unstyled text in; `null` keeps the frame's own. */
  ink?: Rgb | null;
  /** The frame width the sheets were resolved at, and the widths they compared against (`letterBand`). */
  frameWidth?: number;
  breaks?: readonly LetterBreak[];
  /** The folded document's own reading of its page ({@link fold}), or `null`. */
  foldPaper?: LetterPaper | null;
  /**
   * The Content-IDs of every `cid:` image this document references and could NOT resolve —
   * distinct, in document order, still rendered as blanked boxes. The component reports them
   * so the shell can fetch exactly these parts and re-run the pass with
   * {@link SanitizeOptions.cidImages} filled; a document whose references all resolved (or
   * that has none) carries an empty array, which is what makes the fetch effect terminate.
   */
  cids: string[];
  /**
   * The http(s) links the document keeps, in `URL.href` form — distinct, in document order. What
   * the frame reports as on screen (`rendered-links.ts`): the desktop shell opens a frame's link
   * only when it is here.
   */
  links: string[];
  /**
   * The marked links' addresses ({@link markElsewhere}), as in {@link links} and a subset of it:
   * what the desktop shell asks about before it opens one (`rendered_links.rs`).
   */
  asks: string[];
  /**
   * THE DOCUMENT WITH ITS QUOTED HISTORY CUT OUT (`quoted-fold.ts`), or `null`: no history, or not
   * asked for ({@link SanitizeOptions.history}). Its lists are the folded document's own; every
   * field above keeps its whole-document meaning.
   */
  fold: SanitizedFold<BlockedAsset> | null;
  /** The html's reading of its quoted history, which its text part follows (asked with `history`). */
  historyAt?: QuotedVerdict;
  /**
   * The html part was past {@link MAX_HTML_CHARS} and was not rendered at all. Present only
   * in that case, so an ordinary message carries no flag to test.
   */
  oversize?: true;
}

/**
 * The floor under the main thread — not a performance preference.
 * Everything below runs synchronously inside `useMemo`, on the thread that
 * paints the app: linear is a claim about the shapes measured; a cap is a
 * claim about the shape nobody has measured yet. Crossing it renders the
 * text part with {@link COPY.oversize} saying why — honest; hanging is not
 * an outcome. 512 KiB is deliberately generous: `prepareHtmlForStorage`
 * cuts stored html at 256 KiB, so this exists for the path that skips
 * storage and for the day that cap moves.
 */
export const MAX_HTML_CHARS = 512 * 1024;

/**
 * How much of a sender's `alt`, `title`, `abbr` or `aria-*` text an element keeps. That text is
 * read out whole as an accessible name or description, on the frame and in the walk alike (the
 * walk reads the post-passed tree), and no page or tree bound counts it.
 */
export const MAX_ATTR_TEXT_CHARS = 1_024;

/** Cut {@link MAX_ATTR_TEXT_CHARS}-long sender text on one element, never inside a surrogate pair. */
function cutAttrText(node: Element): void {
  const attrs = node.attributes;
  for (let i = 0; i < attrs.length; i++) {
    const { name, value } = attrs[i]!;
    if (value.length <= MAX_ATTR_TEXT_CHARS) continue;
    if (name !== "alt" && name !== "title" && name !== "abbr" && !name.startsWith("aria-")) continue;
    const high = value.charCodeAt(MAX_ATTR_TEXT_CHARS - 1);
    node.setAttribute(name, value.slice(0, high >= 0xd800 && high <= 0xdbff ? MAX_ATTR_TEXT_CHARS - 1 : MAX_ATTR_TEXT_CHARS));
  }
}

/** The last element inside `el` in document order, or `el` when it holds none. */
function lastElementIn(el: Element): Element {
  let last = el;
  while (last.lastElementChild !== null) last = last.lastElementChild;
  return last;
}

/** True when this environment has a DOM the sanitizer can parse with. */
export function sanitizerAvailable(): boolean {
  return typeof window !== "undefined" && DOMPurify.isSupported === true;
}

/**
 * Sanitize one message's html. Returns markup, not a document ({@link buildMailDocument} wraps
 * it); throws nothing — unparseable input yields empty markup and the text part renders. One
 * rule, which replaced a DOMPurify hook that shipped a mutation-XSS by editing sanitizer output
 * as TEXT (`<style>` serializes raw — {@link CUT}): text is rewritten only BEFORE
 * `purify.sanitize`, so an invented shape is markup the sanitizer refuses; after it only
 * ATTRIBUTES change, over the document the frame will have (the hook missed injected `<a>`s; an
 * attribute write cannot re-open the parser). `RETURN_DOM: true` avoids a second parse.
 */
export function sanitizeMailHtml(html: string, opts: SanitizeOptions = {}): SanitizedMail {
  const blocked: BlockedAsset[] = [];
  const sheets: string[] = [];
  const proxy = opts.imageProxy ?? null;
  const cidImages = opts.cidImages ?? null;
  const ownImages = ownImagesOf(cidImages);
  const resolvedRemote = opts.resolvedRemoteImages ?? null;
  // Strictly `=== true`: an absent option, `undefined` and anything else all mean BLOCK.
  const loadPixels = opts.loadPixels === true;
  // The unresolved `cid:` references — distinct, in document order. See {@link SanitizedMail.cids}.
  const cids: string[] = [];
  const cidsSeen = new Set<string>();
  // Where the post-pass met each entry, so the folded document keeps only its own (`quoted-fold.ts`).
  let metAt: Element | null = null;
  const met = {
    blocked: new Map<string, Element[]>(), cids: new Map<string, Element[]>(), links: new Map<string, Element[]>(),
    asks: new Map<string, Element[]>(),
  };
  const note = (m: Map<string, Element[]>, key: string): void => {
    if (metAt === null) return;
    const els = m.get(key);
    if (els) els.push(metAt);
    else m.set(key, [metAt]);
  };
  const recordCid = (cid: string): void => {
    note(met.cids, cid);
    if (cidsSeen.has(cid)) return;
    cidsSeen.add(cid);
    cids.push(cid);
  };
  // The http(s) links the frame keeps — distinct, in document order. See {@link SanitizedMail.links}.
  const links: string[] = [];
  const linksSeen = new Set<string>();
  const recordLink = (href: string): void => {
    const link = linkHref(href);
    if (link === null) return;
    note(met.links, link);
    if (linksSeen.has(link)) return;
    linksSeen.add(link);
    links.push(link);
  };
  // The marked links' addresses — distinct, in document order. See {@link SanitizedMail.asks}.
  const asks: string[] = [];

  // `light: true`, `reflow: false` and `prose: false` on both refusals are not readings of
  // anything — neither path renders a frame, so nothing consults any of them. They are stated
  // rather than left optional so the fields are total. `prose: false` in particular is the
  // conservative side: these branches produce no document to have read, and a `true` here would
  // send an unparseable message down the frameless path on the strength of nothing.
  if (!sanitizerAvailable()) {
    return { html: "", blocked, sheets, light: true, reflow: false, prose: false, rich: null, background: null, cids, links, asks, fold: null };
  }
  if (html.length > MAX_HTML_CHARS) {
    return {
      html: "", blocked, sheets, light: true, reflow: false, prose: false, rich: null, background: null, cids, links, asks, fold: null,
      oversize: true,
    };
  }

  const seen = new Map<string, number>();
  const record = (url: string, via: BlockedAsset["via"], pixel: boolean): number => {
    const key = `${via}:${url}`;
    note(met.blocked, key);
    const previous = seen.get(key);
    if (previous !== undefined) return previous;
    const index = blocked.length;
    seen.set(key, index);
    blocked.push({ url, host: hostOfUrl(url), via, pixel });
    return index;
  };
  const recordSheet = (url: string): void => {
    if (!sheets.includes(url)) sheets.push(url);
  };

  /**
   * `<style>` LIVES IN `<head>`, AND THE SANITIZER ONLY EVER SEES `<body>`. DOMPurify parses into a body context and
   * returns the body's content, so a stylesheet in the head is silently dropped — which would mean every designed
   * mail arrives unstyled and the whole point of rendering html is lost. So the styles are moved into the body first,
   * in source order, where `<style>` is still valid html and the sanitizer can see them. The head is otherwise
   * discarded, which is how `<base href>` and `<meta http-equiv= refresh>` leave — and they are also in {@link
   * FORBID_TAGS}, because "the parser happened to put it somewhere we throw away" is not a rule anybody can rely on.
   */
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const headStyles = [...parsed.head.querySelectorAll("style")];
  for (const s of headStyles.reverse()) parsed.body.insertBefore(s, parsed.body.firstChild);

  const purify = DOMPurify;

  /**
   * What replaces a remote `url()` in css: the proxy when the reader has consented and the url is not beacon-shaped,
   * `null` (⇒ `none`) otherwise. A css `url()` in a STYLESHEET has no width or height to inspect, so {@link
   * BEACON_PATH} is the only signal there. In an element's own inline `style` there IS one, and `declaresPixel` is
   * passed in as `tiny` — otherwise a 1×1 box whose beacon hides in a css background classifies as a picture. That
   * asymmetry is the reason this is a named function rather than an inline lambda: the img branch and this one must
   * agree that a beacon is never fetched, and one place saying it is easier to keep true than two.
   */
  const cssUrl = (url: string, images: Map<string, boolean>, tiny = false): string | null => {
    const beacon = tiny || BEACON_PATH.test(decodeUnreservedEscapes(url));
    record(url, "css", beacon);
    // `loadPixels` lifts the beacon override and nothing else — the proxy is still the only road.
    const via = proxy && (!beacon || loadPixels) ? proxy(url) : null;
    if (!via) return null;
    images.set(via, beacon);
    return via;
  };
  /** Each sheet's parked text (its proxied urls as `none`) to its live text and urls, in document order. */
  const liveSheets = new Map<string, { live: string; images: ReadonlyMap<string, boolean> }[]>();

  /**
   * How a style-attribute `url(cid:…)` resolves: the SAME map and the SAME gate as the `<img>`
   * branch — exact Content-ID match (case-sensitive, brackets already stripped by
   * {@link cidOfSrc}), the value admitted only through {@link inlineImageAdmitted}. An unresolved
   * one is RECORDED so the same fetch effect asks for it, and stays verbatim — inert — until the
   * map grows and this pass runs again. It is never counted in `blocked`: a `cid:` is not a
   * remote image and must not trip the "images blocked" notice.
   */
  const cidResolved = (cid: string): string | null => {
    const resolved = cidImages?.get(cid);
    return resolved && inlineImageAdmitted(resolved, ownImages) ? resolved : null;
  };
  const cssCid = (cid: string): string | null => {
    const resolved = cidResolved(cid);
    if (resolved === null) recordCid(cid);
    return resolved;
  };
  // The http(s) links the post-pass names a host for; {@link markElsewhere} judges their labels.
  const hosted: Element[] = [];
  // The last element of each of those links the walk is inside, and the titled elements in them.
  const linkEnds: Element[] = [];
  const titledInLinks: Element[] = [];

  /**
   * THE POST-PASS, ONE ELEMENT AT A TIME. Attributes only — see the header of this function
   * for why that is the line and not a coincidence. It runs over the FINAL document, so what
   * it annotates is what the reader gets, however that element came to be there.
   */
  const onAttributes = (node: Element): void => {
    metAt = node;
    const tag = node.tagName.toLowerCase();
    cutAttrText(node);
    if (linkEnds.length > 0 && node.hasAttribute("title")) titledInLinks.push(node);

    // Decided FIRST, and used by both the style-attribute rewrite below and the img branch, so
    // the answer cannot depend on which of them happens to run first.
    const pixel =
      tag === "img" && (declaresPixel(node) || BEACON_PATH.test(decodeUnreservedEscapes(node.getAttribute("src") ?? "")));

    const written = node.getAttribute("style");
    const original = atWindowHeight(written);
    if (original !== null && original !== written) node.setAttribute("style", original);
    const proxiedCss = new Map<string, boolean>();
    neutraliseStyleAttr(node, (url) => cssUrl(url, proxiedCss, pixel || declaresPixel(node)), cssCid);
    if (original !== null && proxiedCss.size > 0) {
      // Parked with those urls as `none`: the frame would fetch them all at parse.
      node.setAttribute(DEFERRED_STYLE_ATTR, node.getAttribute("style") ?? "");
      node.setAttribute("style", neutraliseCss(original, () => null, undefined, cidResolved));
      deferCss(node, proxiedCss);
    }
    if (tag === "style") {
      const live = liveSheets.get(node.textContent ?? "")?.shift();
      if (live) {
        node.setAttribute(DEFERRED_SHEET_ATTR, live.live);
        deferCss(node, live.images);
      }
    }

    // A background image is a picture, and dark viewing must not negate it. The dark filter
    // inverts everything under it, and {@link FRAME_CSS} negates `img` back so photographs and
    // logos keep their real colours; an element painted with a CSS background image is the same
    // picture by another spelling, so it is MARKED here and counter-inverted by the sheet. Only
    // a surviving `url()` counts: the rewrite above has turned every REMOTE one into `none`, so
    // what is left is `data:` (and `cid:`) — rare, and written for the case where it is not,
    // because the shape it fixes is a logo band rendering as its own photographic negative.

    // The artifact this buys, named rather than discovered later: a filter applies to an
    // element AND its descendants, so counter-inverting a box with both a background image and
    // text puts that TEXT back to its original colour too — dark ink on a dark surface; CSS
    // cannot invert a box's background and not its content. The trade is deliberate: a hero
    // banner whose picture is its point reads correctly and its overlaid caption reads worse,
    // which is better than the banner arriving as a negative. Same escape as everywhere in this
    // transform — the reader can drop the message back to its original colours.
    const styled = node.getAttribute(DEFERRED_STYLE_ATTR) ?? node.getAttribute("style");
    if (styled && /background[^:;]*:[^;]*url\(/i.test(styled)) {
      node.setAttribute("data-ohmail-bgimg", "1");
    }

    // `background="…"` on <body>/<table>/<td> is html 3.2 and bulk mail still emits it.
    // Dropped rather than rewritten even under consent: it is a deprecated attribute with no
    // reliable layout meaning left, and nothing in the last fifteen years of mail depends on
    // it rendering. Counted, so the bar still says it was there.
    const bg = node.getAttribute("background");
    if (bg) {
      node.removeAttribute("background");
      if (REMOTE_URL.test(bg)) record(bg, "attr", BEACON_PATH.test(decodeUnreservedEscapes(bg)));
    }

    if (tag === "img") {
      // Let WebKit defer decoding pictures below the reading line without delaying their load.
      node.setAttribute("decoding", "async");
      const src = node.getAttribute("src") ?? "";
      const style = (node as HTMLImageElement).style;
      const height = node.getAttribute("height") ?? "";
      const size = imageSizeOf(node);
      const cssHeight = style.getPropertyValue("height");
      const waitsFlat = cssHeight === "auto" || (cssHeight === "" && height === "");
      const needsSpace = opts.reserveImages && !pixel && !size && waitsFlat;
      // An unnamed picture is otherwise read out by its src (a blob: or data: URL): a beacon is hidden, the rest named.
      if (proseNameOf(node) === null) node.setAttribute("alt", pixel ? "" : COPY.picture);
      // `srcset` is a second, independent way to name a remote image and a blocker that
      // only reads `src` leaves it fetchable. It is dropped whole rather than parsed:
      // there is no consent story for a candidate set.
      const srcset = node.getAttribute("srcset");
      if (srcset) {
        node.removeAttribute("srcset");
        for (const cand of srcset.split(",")) {
          const u = cand.trim().split(/\s+/)[0];
          if (u && REMOTE_URL.test(u)) record(u, "srcset", pixel);
        }
      }
      if (REMOTE_URL.test(src)) {
        // A folded letter keeps the full list's indices. No sender URL goes in the frame.
        const index = record(src, "img", pixel);
        if (!pixel) node.setAttribute("data-ohmail-remote", String(index));
        // A BEACON IS NEVER FETCHED, NOT EVEN AFTER CONSENT, NOT EVEN THROUGH THE PROXY: Found by driving a real
        // browser at a live newsletter with consent granted: the beacon went through the proxy alongside the
        // message's real images. That is not a leak of the READER — the proxy's url-only signature means their IP
        // never travels — but the ESP still learns that this message was opened, at that minute, because somebody
        // asked. "Show images" is a request for the pictures; nobody consents to a beacon, and there is no image
        // behind one to show. So `pixel` overrides `proxy`. It is decided from the two signals in the message itself
        // ({@link declaresPixel}, {@link BEACON_PATH}) and it can therefore be wrong in one direction: a 1×1 spacer
        // stays blank, which costs nothing, and a picture at a beacon url stays blank until the pixel switch is off.

        // UNLESS THE ACCOUNT SAID OTHERWISE (mail 0072): `loadPixels` is the reader's own switch, off by default, and
        // it lifts exactly this override: a classified beacon then takes the proxy like any picture. It cannot widen
        // anything else — with no proxy it is inert, and the CSP still admits only the proxy's own path, so a beacon
        // that reached the document by another route fetches nothing.
        /* A PICTURE THIS CLIENT ALREADY HOLDS THE BYTES OF. Checked before the proxy because on
           the pipe-door there IS no proxy, and after `pixel` for the reason the whole paragraph
           above gives: a beacon is never fetched, so it is never resolved, and the `!pixel` term
           here says so rather than trusting the map to be well-formed. */
        const resolved = !pixel || loadPixels ? resolvedRemote?.get(src) : undefined;
        if (resolved) {
          node.setAttribute("src", resolved);
        } else if (proxy && (!pixel || loadPixels)) {
          const via = proxy(src);
          // Parked over a blank: the frame runs no script, so `proxied-images.ts` starts it once loaded.
          node.setAttribute("src", via === "" ? "" : BLANK_GIF);
          if (via !== "") {
            node.setAttribute(DEFERRED_SRC_ATTR, via);
            // The blank image's 1:1 ratio must not decide the waiting picture's size.
            if (size && !style.aspectRatio) parkDeclaredRatio(node as HTMLImageElement, size);
            if (waitsFlat && !size) node.setAttribute(PARK_FLAT_ATTR, "1");
          }
        } else {
          node.setAttribute("src", BLANK_GIF);
          node.setAttribute("data-ohmail-blocked", "1");
          if (!pixel) sizeUnavailableImage(node as HTMLImageElement, size, waitsFlat);
        }
        // WHAT THIS IMAGE WAS JUDGED TO BE, kept on the element because `data-ohmail-blocked`
        // cannot answer it: under the manual mode a picture and a beacon are both blanked and
        // both carry that marker, so a reader of the final document could not tell "this message
        // shows nothing" from "this message shows a photograph the reader has not asked for yet".
        // The COMPONENT asks that question from `blocked[].pixel` rather than from the document
        // (see the render branch's `showsPicture`); this attribute is the same fact spelled onto
        // the element, for a reader of the frame's own document. A sender's own copy of it cannot
        // survive `ALLOW_DATA_ATTR: false` — the single gate the anti-phishing markers rely on.
        if (pixel) node.setAttribute("data-ohmail-pixel", "1");
      } else if (CID_URL.test(src)) {
        // ── AN EMBEDDED IMAGE RESOLVES FROM THE MESSAGE'S OWN BYTES, OR STAYS BLANK ───────
        //
        // A `cid:` names a part of this very message; it cannot phone home, so resolving it
        // costs the sender nothing to learn and the reader their own signature logos, pasted
        // screenshots and embedded receipts. The caller supplies a URL per part (the engine
        // fetched the part itself — never any url the sender wrote) and this branch does
        // exactly one thing with it: an ATTRIBUTE write, the only kind of write the post-pass
        // is allowed. {@link inlineImageAdmitted} gates every value, so a map entry that is
        // neither a small-raster data: URI nor this message's own `blob:` blanks like a missing one.
        const cid = cidOfSrc(src);
        const resolved = cid ? cidImages?.get(cid) : undefined;
        if (cid && resolved && inlineImageAdmitted(resolved, ownImages)) {
          node.setAttribute("src", resolved);
        } else {
          if (cid) recordCid(cid);
          node.setAttribute("src", BLANK_GIF);
          const pending = cid && opts.settledCids && !opts.settledCids.has(cid);
          node.setAttribute("data-ohmail-embedded", pending ? "pending" : "1");
          if (!pending) sizeUnavailableImage(node as HTMLImageElement, size, waitsFlat);
          if (pending && opts.reserveImages && size && !style.aspectRatio) parkDeclaredRatio(node as HTMLImageElement, size);
          if (pending && needsSpace) node.setAttribute(PARK_FLAT_ATTR, "1");
        }
      } else if (!src.startsWith("data:")) {
        // Anything relative. It cannot be resolved from here, and a browser renders an
        // unresolvable src as a broken-image glyph in the middle of the mail.
        node.setAttribute("src", BLANK_GIF);
        node.setAttribute("data-ohmail-embedded", "1");
        sizeUnavailableImage(node as HTMLImageElement, size, waitsFlat);
      }
      return;
    }

    if (tag === "a") {
      // Already filtered by `ALLOWED_URI_REGEXP`: a `javascript:` href arrives here as the
      // empty string because DOMPurify removed the attribute. Re-reading the same constant
      // is what turns "no usable destination" into something a reader can SEE — the link
      // stays on screen, struck through, saying so — instead of a live-looking link that
      // does nothing when pressed.
      const href = (node.getAttribute("href") ?? "").trim();
      const target = linkHref(href) ?? mailtoTargetOf(href);
      if (!SAFE_HREF.test(href) || !target) {
        node.removeAttribute("href");
        node.setAttribute("data-ohmail-inert", "1");
        return;
      }
      // Forced, not defaulted. A link with no target navigates the FRAME, which would
      // replace the message with the destination — and would do it without the sandbox's
      // top-navigation permission, so the app would look like it had eaten itself.
      node.setAttribute("href", target);
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer nofollow");
      recordLink(href);
      const host = REMOTE_URL.test(href) ? hostOfUrl(href) : "";
      if (host) {
        node.setAttribute("data-ohmail-host", host);
        node.setAttribute("title", BODY_TEXT_COPY.linkTitle(host));
        // Judged after the pass, when the sheets match the document the frame gets.
        hosted.push(node);
        linkEnds.push(lastElementIn(node));
      }
    }
  };

  /**
   * Data table or layout table — decided here, because CSS inside the frame cannot. The reflow sheet needs two
   * opposite wrapping rules for one element: a LAYOUT cell needs `overflow-wrap:anywhere`, or one long tracked link's
   * min-content forces the whole letter into a sideways scroll; a DATA cell — an invoice line — needs the opposite,
   * because `anywhere` lets auto table layout crush the table and split the values themselves ("3,528.00" rendered as
   * "3,528." over "00" on a 390px walk). No selector can tell those apart, so the document has to say which is which:
   * an ATTRIBUTE, `data-ohmail-datatable`, the only kind of write the post-pass may perform. A sender's own copy of
   * the stamp dies at `ALLOW_DATA_ATTR: false`, and this classifier re-decides from shape alone.
   */

  /**
   * What counts as data — each clause a real mail shape: it nests no table (nesting is how layout grids are BUILT,
   * and a wrapper is a wrapper whatever its cells look like); two-plus rows and columns (a single row or column has
   * no alignment to protect); then any of a header row (`th` is a sender saying "these are fields"), a declared
   * border grid (`border="1"` is how bulk invoices draw one), or every cell being short text without block children.
   * The costs are asymmetric by design: data-read-as-layout keeps today's behaviour (a value may split);
   * layout-read-as-data costs a sideways scroll on that letter — so the block-content and length checks hold the
   * second, worse error down: a cell holding a `div`, `p` or picture is composing a page, and a cell past 120
   * characters is a sentence whatever it is wearing.
   */

  /**
   * `test/message-body-tables.test.ts` holds all of it, forged stamps included.
   */
  const DATA_CELL_MAX_CHARS = 120;
  const markDataTables = (root: Element): void => {
    for (const table of root.querySelectorAll("table")) {
      if (table.querySelector("table")) continue;
      const rows = table.querySelectorAll("tr");
      if (rows.length < 2) continue;
      let cols = 0;
      for (const row of rows) cols = Math.max(cols, row.children.length);
      if (cols < 2) continue;
      const border = Number.parseInt(table.getAttribute("border") ?? "0", 10);
      let data = table.querySelector("th") !== null || (Number.isFinite(border) && border > 0);
      if (!data) {
        data = true;
        for (const cell of table.querySelectorAll("td")) {
          if (
            cell.querySelector("div,p,img,ul,ol,h1,h2,h3,h4,h5,h6,blockquote,pre,hr") ||
            (cell.textContent ?? "").trim().length > DATA_CELL_MAX_CHARS
          ) {
            data = false;
            break;
          }
        }
      }
      if (data) table.setAttribute("data-ohmail-datatable", "1");
    }
  };

  /**
   * ── THE PRE-PASS. THE ONLY TEXT REWRITE IN THIS FILE, AND IT IS UPSTREAM OF EVERYTHING ──
   *
   * Every `<style>` in the document, not just the ones in `<body>`: the hoist above moved the
   * head's stylesheets as NODES, so a single walk covers both and there is no second path to
   * remember. Whatever this produces is a STRING the sanitizer then parses, which is what
   * makes "the sanitizer has the last word" a property of the arrangement rather than a
   * promise — see the comment on the `sanitize` call below, which is where that property
   * actually lives.
   */
  const frameWidth = opts.frame?.width ?? LETTER_FRAME_DEFAULT_PX;
  const media = letterMediaAt({ width: frameWidth });
  // Each sheet's text before its conditions were decided: the layout classifiers read it, so a width never moves a letter between them.
  const unresolved = new Map<string, string[]>();
  for (const el of parsed.querySelectorAll("style")) {
    const raw = el.textContent ?? "";
    // Decided for this frame first: no sender condition reaches DOMPurify or the frame, and a picture in a block that does not apply is never counted.
    const text = atWindowHeight(media.sheet(raw, { media: el.getAttribute("media"), type: el.getAttribute("type") }));
    if (text === null) {
      el.remove();
      continue;
    }
    const images = new Map<string, boolean>();
    const live = neutraliseCss(text, (u) => cssUrl(u, images), recordSheet);
    // Parked with its proxied urls as `none`; the post-pass hands the live text to the frame's queue.
    el.textContent = images.size > 0 ? neutraliseCss(text, () => null) : live;
    if (images.size > 0) {
      const same = liveSheets.get(el.textContent) ?? [];
      same.push({ live, images });
      liveSheets.set(el.textContent, same);
    }
    const before = unresolved.get(el.textContent) ?? [];
    before.push(neutraliseCss(raw, () => null));
    unresolved.set(el.textContent, before);
  }

  /**
   * ── THE ARGUMENT IS A STRING, AND THAT IS THE LOAD-BEARING PART ─────────────────────────
   *
   * DOMPurify also accepts a NODE (`purify.cjs.js:2291-2296`), and with `RETURN_DOM` it would
   * work — which is why this is written down rather than left to look like a style choice.
   * Handing it `parsed.body` moves the serialize/reparse round-trip from INSIDE the sanitizer
   * to the caller's own `innerHTML` at the end, and a `<style>` text the pre-pass rewrote
   * would then reach the frame without the sanitizer ever having parsed it — the mutation-XSS
   * this file was rearranged to close, restored by a one-token edit that typechecks.
   */
  const sanitized = purify.sanitize(parsed.body.innerHTML, {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
      ALLOWED_URI_REGEXP: SAFE_HREF,
      ADD_URI_SAFE_ATTR: PRESENTATION_ATTR,
      // `FORCE_BODY` IS WHY THE SENDER'S STYLESHEET SURVIVES AT ALL: Without it, DOMPurify's own `DOMParser` pass
      // hoists a leading `<style>` into `<head>` — the html parser's ordinary behaviour — and DOMPurify returns
      // `body.innerHTML`, so the stylesheet is silently gone. Measured against dompurify 3.4.13:
      // `<style>.a{color:red}</style><p>hi</p>` sanitized to `<p>hi</p>` under FOUR different configurations,
      // including one that named `style` in `ALLOWED_TAGS` and emptied `FORBID_CONTENTS`. With `FORCE_BODY: true` the
      // same input keeps the style. It is the difference between "mail renders like mail" and "every designed message
      // arrives as a single unstyled column", and no security assertion notices.

      // Safe here for the reason the whole shape is safe: the stylesheet lands in a sandboxed frame with `default-src
      // 'none'`, where it can neither fetch nor escape. DOMPurify's own mXSS rule still removes a `<style>` whose
      // text contains element markup (measured: `<style><img src=x onerror=…></style>` → empty string) — and since
      // the pre-pass above, the text that rule inspects is the NEUTRALISED text, which is the text the frame is going
      // to get. Before, it inspected a string nobody shipped.
      FORCE_BODY: true,
      // `ALLOW_DATA_ATTR: false` IS THE GATE ON MARKER FORGERY, AND IT IS THE ONLY ONE: Everything this file marks up
      // with — `data-ohmail-host`, `data-ohmail-elsewhere`, `data-ohmail-inert`, `target`, `rel` — is written by the
      // post-pass, which runs AFTER DOMPurify has filtered every attribute, so none of them needs to be allowed here.
      // A SENDER'S copy of them must not survive: `<a href="mailto:x@y" data-ohmail-host= A `mailto:` has no host, so
      // the post-pass cannot overwrite a forged `data-ohmail-host` on one — this line is the ONLY thing that refuses
      // it, and the post-pass deliberately does not clear markers it did not set: a second removal would leave this
      // flag unwatchable (deleting either would keep the suite green).

      // Measured: adding `ADD_ATTR: ["data-ohmail-host", "target"]` leaves the suite GREEN (the post-pass overwrites
      // both on any http(s) link); flipping THIS to `true` goes red. The mutation in `test/message-body.test.ts` is
      // therefore on this flag, and the fixture is a `mailto:`.
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: true,
      KEEP_CONTENT: true,
      RETURN_DOM: true,
    }) as unknown as HTMLElement | null;

  // The sanitizer's diagnostic entries point back to elements and their entire document.
  purify.removed.length = 0;
  // `IS_EMPTY_INPUT` returns null under `RETURN_DOM`, which is a message with no html left.
  if (!sanitized) {
    return { html: "", blocked, sheets, light: true, reflow: false, prose: false, rich: null, background: null, cids, links, asks, fold: null, frameWidth, breaks: media.breaks };
  }

  // ── THE POST-PASS. Over the document the frame will have, not the one we handed over. ──
  for (const node of sanitized.querySelectorAll("*")) {
    onAttributes(node);
    while (linkEnds[linkEnds.length - 1] === node) linkEnds.pop();
  }
  metAt = null;
  markElsewhere(sanitized, hosted);
  // A sender's title inside an http(s) link would stand in for "Goes to" on hover. Dropped after
  // the labels are read (attr() may draw it); a picture keeps the words as its alt, no tooltip.
  for (const el of titledInLinks) {
    if (el.hasAttribute("data-ohmail-host")) continue; // a link inside, naming its own host
    const title = el.getAttribute("title") ?? "";
    if (el.localName === "img" && !el.hasAttribute("alt") && title.trim() !== "") el.setAttribute("alt", title);
    el.removeAttribute("title");
  }
  // A marked link asks before it opens (`link-ask.ts`): its address rides beside it, and a page
  // that asks in a tab of its own takes the `href` away until the frame is armed.
  for (const a of hosted) {
    if (!a.hasAttribute("data-ohmail-elsewhere")) continue;
    const url = linkHref((a.getAttribute("href") ?? "").trim());
    if (url === null) continue;
    a.setAttribute(ASK_ATTR, url);
    if (opts.askInPage === true) a.removeAttribute("href");
    const at = met.asks.get(url);
    if (at) at.push(a);
    else {
      met.asks.set(url, [a]);
      asks.push(url);
    }
  }
  markDataTables(sanitized);

  // Read AFTER the post-pass, from the final document, for the same reason the post-pass runs
  // there: what the reader is shown is what this must be an answer about. Both are READS — the
  // post-pass above is the last thing that writes, and it writes attributes only, which is the
  // rule this whole function is arranged around. The body element is gone from the document, so
  // its own attributes are read from the parse.
  const sanitizedSheets = [...sanitized.querySelectorAll("style")].map((s) => s.textContent ?? "");
  const own: LetterBody = { bgcolor: parsed.body.getAttribute("bgcolor"), text: parsed.body.getAttribute("text"), style: parsed.body.getAttribute("style") };
  const paper = letterPaperOf({ sheets: sanitizedSheets, body: own, root: sanitized as unknown as QuotedDomNode, tree: quotedDomTree });
  // The divergence `prose` reserved room for: `reflow` still answers
  // `isRigidLayout` alone (a fixed canvas must be scaled); `prose` answers
  // "did the sender lay something out?" — rigid OR designed keeps its
  // frame, only the letter is set in the app's type. Both classifiers read
  // the SANITIZED document's own sheets — DOMPurify drops a `<style>` whose
  // text smells of markup, and a canvas living only in a dropped sheet is
  // one the rendered document has not got. Both scans take the sheets one
  // element per entry, rule-wise through {@link sheetsDeclare}: a joined
  // view manufactured declarations across sheet EOFs, and a flat regex
  // read comment text as canvas evidence.
  const classSheets = sanitizedSheets.map((t) => unresolved.get(t)?.shift() ?? t);
  const rigid = isRigidLayout(sanitized, classSheets);
  const designed = rigid || isDesignedLayout(sanitized, classSheets);
  const designedTable = designed && sanitized.querySelector("table") !== null;
  // A wide picture can set the minimum width of even a single-column layout; a logo or a beacon cannot.
  const tableCanvas =
    designedTable &&
    (rigid ||
      sanitized.querySelector("table table, tr > :is(th,td):nth-child(2)") !== null ||
      hasWidePicture(sanitized));
  const tableColours = designedTable && hasTableColours(sanitized, sanitizedSheets);
  const whole = sanitized.innerHTML;
  // THE WALK RUNS ON THE SAME ELEMENT the line above serialized — the sanitized, post-passed
  // document — and only for a mail the frame will not render. What it emits is data (text runs,
  // bounded ints, gated hrefs); the serialized string stays the frame's.
  const reserveImages = opts.reserveImages === true;
  const rich = designed ? null : buildRichNodes(sanitized, ownImages, reserveImages);
  // Last, because it cuts the tree: everything above is about the whole document.
  const folded = opts.history === true
    ? foldSanitized(sanitized, {
      prose: rich !== null, blocked, cids, links, asks, met, walk: (holder) => buildRichNodesOf(holder, ownImages, reserveImages), subject: opts.subject, envelope: opts.envelope,
    })
    : null;
  // The folded document is its own: the cut left only what it draws in `sanitized`.
  const foldPaper = folded?.fold
    ? letterPaperOf({
      sheets: [...sanitized.querySelectorAll("style")].map((s) => s.textContent ?? ""), body: own, root: sanitized as unknown as QuotedDomNode, tree: quotedDomTree,
    })
    : null;
  return {
    html: whole,
    blocked,
    sheets,
    light: paper.light,
    reflow: !rigid,
    tableCanvas,
    tableColours,
    prose: !designed,
    rich,
    background: paper.ground,
    paper: paper.paper,
    canvasPaper: designed ? paper.page : null,
    ink: paper.ink,
    frameWidth,
    breaks: media.breaks,
    foldPaper,
    cids,
    links,
    asks,
    fold: folded?.fold ?? null,
    historyAt: folded?.historyAt,
  };
}

// ── the document ───────────────────────────────────────────────────────────────────────

/**
 * A url this file hands the proxy purely so the proxy will mint one back. Never fetched, and
 * never in a document — {@link proxyImgSource} reads the SHAPE of the answer and discards it.
 * `.invalid` is reserved by RFC 2606 and resolves nowhere, so a mistake here fetches nothing.
 */
const CSP_PROBE_URL = "https://csp-probe.invalid/probe.png";

/**
 * A CSP `host-source` this file is willing to write into a double-quoted `<meta content="…">`. A syntax
 * gate, not a policy one — the source is derived from a caller's function. Two characters would be
 * catastrophic and both are legal in a url path: `;` ends the directive (a path could append `script-src
 * 'unsafe-inline'`) and `"` ends the attribute. `URL` percent-encodes the second and NOT the first — the
 * asymmetry that is easier to refuse than remember. So the shape is a positive list: scheme, host,
 * optional port, a path of unreserved characters and `/`. `%` is excluded too — CSP matches after
 * percent-decoding, so an encoded path is a second spelling of the same source. Anything else answers
 * `null`, which is the blocked policy ({@link proxyImgSource}).
 */
const CSP_HOST_SOURCE = /^https?:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?\/[A-Za-z0-9._~/-]*$/;

/**
 * The one url the frame may fetch, as a CSP source — or `null`: fetch nothing. Not `'self'`
 * (every url on this origin): twice a url the sanitizer left behind resolved against the
 * embedder into an authenticated same-origin GET the old policy permitted. Naming the PATH ends
 * the family — both prior fixes become redundant. Measured in Chromium: exact path matches
 * (query/fragment ignored); prefixes and case variants blocked; `%`-spellings match after
 * decoding ({@link CSP_HOST_SOURCE} refuses `%`). The redirect hole is closed at the proxy
 * (never 3xx, mutation-watched). Minted via the caller's proxy fn ({@link CSP_PROBE_URL});
 * fail-closed null. An empty answer (a window that may not read for this account) and a path
 * that ends in `/` (a directory source, the origin's root its widest) are null too: either would
 * name every path under it.
 */
export function proxyImgSource(proxy: (url: string) => string, pageOrigin: string): string | null {
  let minted: string;
  try {
    minted = proxy(CSP_PROBE_URL);
  } catch {
    return null;
  }
  if (minted === "") return null;
  let origin: string;
  try {
    origin = new URL(pageOrigin).origin;
  } catch {
    return null;
  }
  let u: URL;
  try {
    // The proxy's own url may be root-relative (`/api/img?…`) or absolute; both resolve here
    // exactly as the browser resolves the `src` this same function will write, which is the
    // whole point of deriving the source from it.
    u = new URL(minted, origin);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.origin !== origin) return null;
  if (u.pathname.endsWith("/")) return null;
  const source = `${u.origin}${u.pathname}`;
  return CSP_HOST_SOURCE.test(source) ? source : null;
}

/**
 * The frame's own Content-Security-Policy. THIS IS THE ENFORCEMENT: everything above is presentation and accounting;
 * this line makes "opening a message fetches nothing" true for the remote-reference shape nobody has thought of — an
 * allow-list of `data:` and `blob:` over a `default-src 'none'`, so an unknown vector is refused by not being mentioned.
 * `img-src` gains ONE SOURCE — the image proxy's own path, nothing else — when images are consented: the one place a
 * consented image may come from is our own proxy, which fetches server-side so the sender never sees the reader.
 * {@link proxyImgSource} decides whether such a source can be stated at all; `null` here is the blocked policy. There
 * is no policy under which this frame may name a sender's host or any other path of ours.
 */

/**
 * This policy is an INTERSECTION with the app's own, measured in Chrome: a `srcdoc` document
 * inherits the embedder's policy container. A control page rendering a real marketing message
 * RAW in a plain `srcdoc` frame under the app's CSP produced five requests, every one reported
 * `[FAILED] csp` — the open-tracking beacon among them; the same control without the app CSP
 * fetched that beacon `[200]`. So the app's `img-src 'self' data: blob:` is a real second
 * layer. The intersection is also why this directive is the ONLY place the narrowing can
 * happen: the app's policy must keep `'self'` in `img-src` (the product chrome is same-origin
 * images), so a frame that says `'self'` inherits the app's breadth rather than adding to it.
 */

/**
 * A separate cookie-less origin for the proxy is the stronger version, and it is not what was built — recorded rather
 * than dropped. The proxy's AUTHORISATION is the host-only `tf_session` cookie plus an owned `mid`
 * (`packages/api/src/routes/privacy.ts`), so a cookie-less origin has no authorisation left and would need signed
 * capability urls — new key material, new rotation, a token in a url whose query the sender chose — and it would
 * re-split the single origin `auth/origins.ts` exists to describe. The residue the path narrowing leaves is strictly
 * smaller: a sender who defeats the sanitizer reaches `/api/img` itself, which already refuses without consent,
 * without an owned `mid`, and without passing the SSRF gate — and never carries the reader's address either way.
 */

/**
 * Two more considered and refused. A `<base>` in the frame's head (so relative urls resolve somewhere dead) would
 * need `base-uri` to stop being `'none'` — a widening — to buy a second answer to a question this directive already
 * answers; this file's own rule ({@link SAFE_HREF}) is that two overlapping guards behave as neither. And a source in
 * the BLOCKED policy for a future `cid:` url: blocked-by-default is the product's central promise, and the slice that
 * resolved `cid:` references confirmed the refusal — they resolve to the part's own bytes
 * ({@link SanitizeOptions.cidImages}): a `data:` URI, or the object URL this window minted. `blob:` names no host: it
 * resolves in-process or not at all, and the sanitizer writes one only by membership in this message's own map
 * ({@link inlineImageAdmitted}); the frame shares the window's origin (`allow-same-origin`), which is what lets it
 * read one. @param imgSource the proxy's own source expression from {@link proxyImgSource}, or `null` for the
 * blocked policy. NOT a boolean: a caller that knows only "images are on" cannot say WHERE from, and that gap is what
 * `'self'` used to paper over.
 */
export function frameCsp(imgSource: string | null): string {
  return [
    "default-src 'none'",
    `img-src data: blob:${imgSource === null ? "" : ` ${imgSource}`}`,
    "style-src 'unsafe-inline'",
    "font-src data:",
    "script-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}

/**
 * The app's own reading size, so a reflowed mail is set in the same type as
 * the rest of the product. These two values are `.msg-body`'s
 * (`packages/ui/src/composites/message.css`), duplicated because the frame
 * is a separate document that inherits nothing — and the duplication is
 * watched: `test/message-body.test.ts` parses `.msg-body` out of that
 * stylesheet and asserts these strings against it. Base only, deliberately
 * unqualified: a sender who sets their own sizes still wins; what it fixes
 * is the mail that declares nothing.
 */
export const NATIVE_FONT_SIZE = "calc(14.5px + var(--type-up))";
export const NATIVE_LINE_HEIGHT = "1.55";

/**
 * The stylesheet the frame starts from — the sheet the letter is printed on. It must lose to
 * anything the sender declares: every rule is unqualified and none is `!important` except two
 * LAYOUT decisions — `:root,:root>body{height:auto}` (the frame is measured under a probe
 * viewport) and the reflow block (capping a declared width at the column IS the reflow; a rule
 * that lost to the sender there would do nothing). `img:not([width])` rather than a blanket
 * `img{max-width:100%}`: bulk mail lays itself out with `width=` attributes inside fixed tables,
 * and clamping those collapses the design — the clamp is for the pasted 4000 px photograph,
 * which never carries a width attribute.
 */
const FRAME_CSS = `
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
/* Keep the system highlight when the reader takes its shortcuts back. */
:root ::selection{background-color:Highlight;color:HighlightText}
/* THE ONE !important IN THIS FILE, and it is a MEASUREMENT rule rather than a style
   preference: the frame is measured under a fixed probe viewport, so a sender's body{height:100%}
   would report the probe's height and clip a 2000px mail to it. It is no longer what stops the
   runaway — see measure() — which is why it can now afford to lose a fight it once had to win.
   :root rather than html on purpose: a sender's html,body{height:300vh!important} is equal
   specificity and LATER in the document, so it used to win outright. Chrome, not theory. */
:root,:root>body{height:auto !important}
/* THE PAPER. --ohmail-paper is the mail's OWN declared background when it has one (see
   letterPaperOf, and buildMailDocument, which is what sets the variable); #fff is the
   default every renderer has always used for mail that declares nothing.
   It matters most for a mail this viewer declines to invert. A sender's dark design usually
   lives on an inner wrapper table, not on a body element the sanitizer keeps — so the frame's
   own white paper showed around and beneath it, and a dark newsletter read as a white card.
   The inverted path overrides this below with #e4e4e4, which is chosen to invert to the app's
   own dark panel; specificity is what keeps the two apart, so the paper applies exactly when
   the filter does not. */
body{margin:0;padding:16px var(--ohmail-paper-inset,16px);background:var(--ohmail-paper,#fff);color:var(--ohmail-ink,#1b1b1b);
  font:15px/1.62 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
  overflow-wrap:break-word}
/* Continue the letter's paper behind its canvas when the body is scaled. */
:root{background:var(--ohmail-paper,#fff)}
/* Center the outer canvas, including the common full-width table with one inner table.
   Leave the sender's layout rules and other tables within the design alone. */
:where(body > :is(table,div,center), td:only-child > table:only-child){
  margin-inline:auto}
img{border:0}
img,svg,video,canvas,object,embed,iframe{--ohmail-holds:auto}
${SCREEN_PICTURES}
img:not([width]){max-width:100%;height:auto}
a{color:#1a56db}
/* A blocked image keeps its space and says what it is, instead of leaving a broken glyph.
   A 1x1 beacon stays 1x1 and therefore stays invisible — a tracker must not be rewarded
   with a visible box for having tried. */
img[data-ohmail-blocked]:not([width="1"]),img[data-ohmail-embedded]:not([width="1"]){
  background:#f4f3ee;outline:1px dashed #d8d5cc;outline-offset:-1px;min-width:14px;min-height:14px}
/* WHERE A LINK ACTUALLY GOES, without a line of script — the frame has none and never will.
   Shown on hover AND on focus, because a keyboard reader is exactly the person who cannot
   see a status bar. \`title\` carries the same sentence for assistive technology. */
a[data-ohmail-host]:not([data-ohmail-elsewhere]){position:relative}
a[data-ohmail-host]:hover::after,a[data-ohmail-host]:focus::after{
  position:absolute;right:0;inset-block-end:100%;pointer-events:none;
  background:var(--ohmail-paper,#fff);
  content:" \\2192 " attr(data-ohmail-host);font-size:.82em;opacity:.75;white-space:nowrap}
/* Said WITHOUT hovering when the visible text names one place and the link goes to another
   — the click-tracker case, which is the one an unsuspecting reader cannot see. */
a[data-ohmail-elsewhere]::after,a[data-ohmail-elsewhere]:is(:hover,:focus)::after{
  position:static;background:none;content:" (" attr(data-ohmail-host) ")";font-size:.82em;opacity:.7;white-space:nowrap}
a[data-ohmail-inert]{text-decoration:line-through;opacity:.75}
/* ── DARK VIEWING, GATED ON ONE ROOT ATTRIBUTE ─────────────────────────────────────────
   The default transform is a single filter on the body — invert lightness, then hue-rotate 180° so
   colours land back near where they started rather than as their complements. White paper
   becomes dark, ink becomes light. It ships in EVERY document, dormant, and is switched by
   :root[data-ohmail-dark] alone: the component sets that attribute on the LIVE frame with
   toggleAttribute (see the effect), so flipping theme never rebuilds the srcdoc and never
   re-parses or re-measures the mail. The body's own default background is a light grey that
   INVERTS to the app's dark panel, so a short mail carrying no background of its own meets
   its surround with no seam. This is a lightness transform, not a redesign: a sender who set
   a dark background gets it inverted to light, which is the known cost of the technique and
   the reason the reader can drop back to the original per message. */
:root[data-ohmail-dark] body{background:#e4e4e4;filter:invert(1) hue-rotate(180deg)}
/* THE CANVAS UNDER A SCALED MAIL, and it exists for the intersection of the two transforms
   below. The body's background normally propagates to the frame's canvas and paints the whole
   viewport — but a body that has been SCALED no longer covers the right-hand edge, and a
   propagated background is painted outside the element's own filter, so that edge would show
   #e4e4e4 as light grey beside an inverted mail. The root paints the existing dark default.
   A designed canvas with its own paper paints that same paper underneath a scaled letter. */
:root[data-ohmail-dark]{background:#1b1b1b}
:root[data-ohmail-dark][data-ohmail-canvas-paper] body{background:var(--ohmail-paper)}
:root[data-ohmail-dark][data-ohmail-canvas-paper][data-ohmail-scaled]::before{
  content:"";position:fixed;inset:0;pointer-events:none;z-index:-1;
  background:var(--ohmail-paper);filter:invert(1) hue-rotate(180deg)}
/* Two wrongs make a right: the body filter negated every picture, so negate the pictures
   back — real images keep their real colours while the page around them stays inverted.
   The [data-ohmail-bgimg] marker is the same picture spelled as a CSS background (see the
   post-pass, which is what sets it, and which also names the artifact this costs).
   video, svg and canvas CANNOT MATCH TODAY and are not a guard: ALLOWED_TAGS admits none of
   them, so the sanitizer removes them before this sheet is ever applied. They are named
   because this is the one place a picture's counter-inversion belongs, so that admitting one
   of those tags is a one-line change here rather than a bug found in a dark theme. */
:root[data-ohmail-dark] img,
:root[data-ohmail-dark] video,
:root[data-ohmail-dark] svg,
:root[data-ohmail-dark] canvas,
:root[data-ohmail-dark] [data-ohmail-bgimg]{filter:invert(1) hue-rotate(180deg)}
/* A blocked-image placeholder is OUR chrome, not the sender's picture. Leave it inverted
   WITH the page (filter:none cancels the re-inversion above) so its box reads as a quiet
   dark panel rather than flipping to a light one on the dark surface. */
:root[data-ohmail-dark] img[data-ohmail-blocked],
:root[data-ohmail-dark] img[data-ohmail-embedded]{filter:none}
/* Large letters paint their dark colours directly, including the paper behind a scaled canvas. */
:root[data-ohmail-dark][data-ohmail-flat] :is(body,img,[data-ohmail-bgimg]){filter:none}
:root[data-ohmail-dark][data-ohmail-flat] a[data-ohmail-host]:not([data-ohmail-elsewhere]):is(:hover,:focus)::after{
  background:#1b1b1b;color:#e4e4e4;-webkit-text-fill-color:currentColor}
:root[data-ohmail-dark][data-ohmail-flat][data-ohmail-canvas-paper][data-ohmail-scaled]::before{content:none}
:root[data-ohmail-dark][data-ohmail-flat] img:is([data-ohmail-blocked],[data-ohmail-embedded]){
  background:#0d0c07;outline-color:#2d2a21}
/* ── SCALE TO FIT, GATED ON THE SECOND ROOT ATTRIBUTE ──────────────────────────────────
   A fixed-width newsletter — 600 or 700 px of table, which is most of bulk mail — is wider
   than a reading column on a narrow window, and the browser's answer is a horizontal
   scrollbar under every message. This is the other answer: lay the mail out exactly as its
   sender wrote it and shrink the RESULT to the column, which is what a phone does with a
   desktop page. Dormant in every document like the dark rules, driven by --ohmail-scale, and
   switched by :root[data-ohmail-scaled] — see measure(), which is what computes both.

   ── COMPOSITION WITH THE DARK FILTER, WHICH IS ON THIS SAME ELEMENT ──────────────────
   The body carries filter (above) and transform (here) at once whenever a wide mail is read
   in a dark theme. CSS defines that order: the element is rendered, the FILTER is applied to
   that rendering, and the TRANSFORM then maps the filtered result into the parent. Nothing
   here depends on the order holding, because a uniform scale and a per-pixel colour operation
   commute — inverting then shrinking and shrinking then inverting produce the same pixels —
   but the two must stay separate properties on one selector each. A shorthand, or a second
   rule that set filter while scaling, would silently drop one of them.

   transform-origin:0 0 because the mail must shrink toward the top-left corner it starts in;
   the default 50% 50% would pull it away from both edges and leave a margin the reader did not
   ask for. And the transform is applied ONLY when it is needed: a transform other than none
   makes the element a containing block for fixed and absolutely positioned descendants, so
   applying scale(1) unconditionally would change how ordinary mail lays out for no gain. */
:root[data-ohmail-scaled] body{transform-origin:0 0;transform:scale(var(--ohmail-scale,1))}
/* ── AND A SCALED DOCUMENT IS NOT A SCROLLER, because its overflow is not real ─────────
   A transform is a PAINT operation: it changes nothing about layout. So a scaled mail's
   \`documentElement\` keeps its full unscaled height while the frame around it is sized to the
   PAINTED extent — and the difference is scrollable overflow the reader can reach and that
   contains nothing. Measured on a collapsed Receipts card carrying a 600px newsletter grid:
   at 1440 the frame was 369px and the document 394 (scale .935), at 390 the frame was 237
   and the document 394 (scale .6, plus 56px of the same phantom sideways). A real wheel over
   that card moved the frame's own document 25px and moved the stream NOT AT ALL — the mail
   slid up inside the card and left blank behind it, which is what "the wheel lands inside an
   unexpanded message" is.

   \`overflow:hidden\` rather than the frame being made taller: the painted extent already fits
   the frame exactly, so there is nothing to show and nothing to clip. \`hidden\` keeps the
   document programmatically scrollable (anchors, \`scrollIntoView\`) while taking it out of the
   wheel's chain, which is the whole of what is wanted.

   GATED ON ITS OWN ATTRIBUTE AND NOT ON \`data-ohmail-scaled\`, because the two conditions are
   not the same one: a mail whose painted extent is past {@link MAX_FRAME_PX} really is taller
   than its frame, and that document must keep its scroller or the tail of a 20 000px mail
   becomes unreachable. \`measure()\` sets this attribute in the same statement that writes the
   height, so the two can never disagree. */
:root[data-ohmail-fitclip]{overflow:hidden}
/* At the readability floor the remaining painted width still needs a scrollbar. */
:root[data-ohmail-fitclip="sideways"]{overflow-x:auto;overscroll-behavior-x:contain}
/* ── REFLOW, GATED ON THE THIRD ROOT ATTRIBUTE ─────────────────────────────────────────
   The other answer to a mail that is wider than its column, and the one most mail should have
   been getting all along: lay it out AT the column instead of laying it out at its natural
   width and shrinking the result. Dormant in every document like the dark and scale rules, and
   switched by :root[data-ohmail-reflow] alone — see isRigidLayout(), which is what decides it,
   and measure(), which reads the same attribute back off the live root and does not fit a
   document that carries it.

   Prose can wrap a long link anywhere. The generic sheet also caps layout boxes and
   restores the minimum width of data cells. In the reader, tables keep their own
   layout rules and their words contribute to the intrinsic width of the letter.

   PREFORMATTED BLOCKS. pre-wrap re-flowed a stack trace's four-thousand-character
     lines and — with anywhere inherited — broke them mid-identifier, which is a different
     document exactly the way a re-flowed header dump is. The block keeps its literal
     whitespace and becomes its OWN scroll container instead, the same construction the
     native path's .msg-pre-wrap uses and for the same reason: the element allowed to be
     wide must sit inside the element that scrolls — here they are the same element, capped
     at the column by the * rule above. */
/* THE FRAME DECLARES THE SLOT ITSELF, and without this line the body renders at the browser's
   default size with every test still green.

   The re-flow frame is a SEPARATE DOCUMENT. It inherits no custom property from the shell, so the
   calc() above resolves against a --type-up that does not exist there — and an unresolvable custom
   property makes the whole declaration invalid at computed-value time, which is font-size: unset,
   not font-size: 14.5px. The mail body would silently become the browser's default.

   The frame is its own width class, so the phone step is decided here on the frame's OWN width
   rather than inherited from the shell's.

   NOTE FOR ANYONE EDITING THIS BLOCK: it is inside a JS template literal, so a backtick or a
   dollar-brace interpolation inside a CSS comment here is a syntax error in the module rather
   than a comment. Both were written here by hand and both broke the build; the second was in
   the sentence warning about the first. */
:root[data-ohmail-reflow]{--type-up:0px}
@media (max-width:640px){:root[data-ohmail-reflow]{--type-up:1px}}
:root[data-ohmail-reflow] body{font-size:${NATIVE_FONT_SIZE};line-height:${NATIVE_LINE_HEIGHT};
  overflow-wrap:anywhere}
:root[data-ohmail-reflow] img{height:auto !important}
/* \`overflow-y:hidden\` is not decoration: CSS coerces a computed \`visible\` to \`auto\` on the
   OTHER axis the moment one axis scrolls, so \`overflow-x:auto\` alone makes this block a
   VERTICAL scroll container too — and on any platform whose horizontal scrollbar takes room
   from the content box (a classic scrollbar, which is what the desktop's WebKitGTK draws) it
   then has a scrollbar's worth of vertical overflow and captures the reader's wheel. The block
   has nothing to scroll vertically — its height IS its content's — so naming the axis clips
   nothing and leaves the stream the only thing a wheel can reach. \`overscroll-behavior-x\`
   keeps a sideways gesture that reaches the block's end from turning into a history swipe.
   Same rule, same reason, on the native path's \`.msg-pre-wrap\`/\`.msg-table-wrap\`. */
:root[data-ohmail-reflow] pre{white-space:pre !important;overflow-x:auto !important;overflow-y:hidden !important;overscroll-behavior-x:contain;overflow-wrap:normal !important}
/* The picture queue clears the waiting size once the bytes are here (proxied-images.ts). */
/* The declared ratio applies only while the blank stands in for the real picture. */
:root img[data-ohmail-waitratio]:is([data-ohmail-blocked],[data-ohmail-embedded]){aspect-ratio:var(--ohmail-parked-ratio)}
:root img[data-ohmail-blockflat]{height:14px !important}
:root img[data-ohmail-parkflat="1"]{height:0 !important}
:root[data-ohmail-reader] img[data-ohmail-parkflat="1"]{height:${IMAGE_PLACEHOLDER_PX}px !important}
:root img[data-ohmail-parkflat="ratio"]{aspect-ratio:var(--ohmail-parked-ratio)}
`;

/**
 * Assemble the whole `srcdoc`. A pure string function on purpose: it is what the jsdom tests assert on, while the
 * live browser test asserts on what a real engine does with it. `dark` IS ONE ATTRIBUTE AND NOTHING ELSE: The dark
 * transform starts in {@link FRAME_CSS}, gated on `:root[data-ohmail-dark]`. All this option does is stamp
 * that attribute on the root element, so the light and dark documents are byte-identical apart from it — which is the
 * property that lets the live flip be a `toggleAttribute` on the frame's own `documentElement` rather than a rebuilt
 * srcdoc. `test/message-body.test.ts` pins that: strip the attribute from the dark output and it must equal the light
 * output exactly, so a dark path that wrapped or re-sheeted the body would go red.
 */
export function buildMailDocument(
  bodyHtml: string,
  /**
   * `imgSource` is the proxy's own CSP source ({@link proxyImgSource}) or `null` for "this
   * document fetches nothing". It replaced an `imagesLoaded: boolean`, and the type change is
   * the point: a caller holding a boolean knows that images are on and NOT where they may come
   * from, so the only policy it could ask for was `'self'` — every url on this origin.
   */
  opts: { imgSource?: string | null; dark?: boolean; reflow?: boolean; paper?: Rgb | null; canvasPaper?: Rgb | null; ink?: Rgb | null; reader?: boolean; fitDesign?: boolean } = {},
): string {
  // The paper rides on the ROOT ELEMENT and is independent of `dark`, so the light and dark
  // builds of the same message still differ by the attribute alone — which is the equality
  // `test/message-body.test.ts` pins and the reason the live flip can be a `toggleAttribute`.
  const ground = opts.canvasPaper ?? opts.paper;
  const vars = [ground ? `--ohmail-paper:${cssColor(ground)}` : "", opts.ink ? `--ohmail-ink:${cssColor(opts.ink)}` : ""]
    .filter((v) => v !== "").join(";");
  const paper = vars ? ` style="${vars}"` : "";
  const canvasPaper = opts.canvasPaper ? " data-ohmail-canvas-paper" : "";
  /**
   * REFLOW IS THE SAME MECHANISM AS DARK: one attribute, a block of dormant rules. It defaults
   * OFF here rather than on, so a caller that does not classify gets exactly the document this
   * function has always built — the classification lives in {@link sanitizeMailHtml}, and a
   * default of `true` would let a caller reflow a newsletter by forgetting a field.
   *
   * It is baked into the srcdoc rather than toggled live, because unlike `dark` it is a
   * property of the DOCUMENT and not of the reader's theme: it can only change when the html
   * changes, and when the html changes the frame is rebuilt anyway.
   */
  const reflow = opts.reflow === true ? " data-ohmail-reflow=\"1\"" : "";
  const reader = opts.reader ? " data-ohmail-reader" : "";
  // Keep the sender's own caps on a fluid design when preserving its layout.
  // Min-content lets the complete body (including both insets) grow with a wide table.
  // The viewport stays at the actual reading width for the sender’s media queries.
  const reflowWidth = opts.fitDesign
    ? `:where(:root[data-ohmail-reflow] :not(table, table *)){max-width:100%}
       :where(:root:not([data-ohmail-reflow]) body){min-width:min-content}
       :where(table){overflow-wrap:normal}
       :root[data-ohmail-breaks] [data-ohmail-long]{overflow-wrap:anywhere}
       :where(:root[data-ohmail-reflow] :is(td,th):not([data-ohmail-datatable] *)){overflow-wrap:anywhere}
       @media (max-width:640px){
         :where(:root[data-ohmail-reflow] :is(td,th):not([data-ohmail-datatable] *) a){font-size:max(1em, ${NATIVE_FONT_SIZE})}
       }`
    : `:root[data-ohmail-reflow] *{max-width:100% !important}
:root[data-ohmail-reflow] :is(table,td,th,div,center){min-width:0 !important}
:root[data-ohmail-reflow] table{table-layout:auto !important}
:root[data-ohmail-reflow] table[data-ohmail-datatable] td,:root[data-ohmail-reflow] table[data-ohmail-datatable] th{overflow-wrap:break-word !important}`;
  return [
    `<!doctype html><html${opts.dark === true ? " data-ohmail-dark=\"1\"" : ""}${reflow}${reader}${canvasPaper}${paper}><head><meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="${frameCsp(opts.imgSource ?? null)}">`,
    // Belongs to the same promise as the CSP: if a consented image is ever fetched through
    // the proxy, not even the path of the page the reader is on travels with it.
    "<meta name=\"referrer\" content=\"no-referrer\">",
    "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">",
    `<style>${FRAME_CSS}\n${reflowWidth}</style></head><body>`,
    bodyHtml,
    "</body></html>",
  ].join("");
}

/** The sandbox tokens, as one string, so the test and the element read the same source. */
export const FRAME_SANDBOX = "allow-same-origin allow-popups allow-popups-to-escape-sandbox";

/**
 * THE VIEWPORT EVERY MEASUREMENT IS TAKEN UNDER — a constant, which is the entire point.
 *
 * `vh`, `vw` and a percentage height all resolve against the frame's own box, and that box is
 * what this component WRITES. Pinning it to one number for the duration of the read turns the
 * measurement into a pure function of the content, so there is no loop to damp. 600 px is
 * chosen to be a plausible reading viewport rather than a degenerate one: `100vh` in a mail
 * then renders as something a person would recognise, and `0` would collapse it.
 */
const PROBE_PX = 600;

/**
 * THE CEILING, AND THE SENDER HAS NO SAY IN IT.
 *
 * Measured on the shipped build: a `150vh` child drove `frame.style.height` to 33 554 400 px
 * and the host page's `scrollHeight` to 33 554 432. {@link PROBE_PX} is what stops that
 * arithmetic; this is what stops the arithmetic nobody has thought of. 20 000 px is roughly
 * twenty-five screens — past any newsletter, short of anything that hurts.
 */
const MAX_FRAME_PX = 20_000;

/**
 * What one frame may draw, counted over the TREE the frame builds from its srcdoc: the shell's own
 * elements included, `<style>` text not. A sanitized document can re-parse into a far larger tree
 * (an inner `<p>` re-opens every enclosing `<b>`), so the count is {@link treeWithin} over the exact
 * string the frame is handed. Past either bound a designed mail renders as text with the oversize
 * sentence: a 511 KiB newsletter built a 13,705-node tree, a 256 KiB table of one-word rows 43,917
 * nodes and 411 ms of main thread; WebKit showed 2,000 elements of newsletter rows in 163 ms.
 */
export const MAX_FRAME_ELEMENTS = 2_048;
export const MAX_FRAME_TEXT_CHARS = 2 * BODY_PAGE_CHARS;

/**
 * Past this many elements in the tree the FIRST parse builds, the sanitize alone is the cost (a
 * 511 KiB letter of 7,400 short paragraphs: a 200 ms task before its text part was drawn), and
 * neither the frame nor the walk could draw the result: the text part renders with the oversize
 * sentence, as past {@link MAX_HTML_CHARS}, and neither `DOMParser` nor the sanitizer is reached.
 */
export const MAX_PARSE_ELEMENTS = MAX_RICH_NODES;

/** The generic sheet limits shrinking. The reader fits a wide column's canvas whole and a narrow one by its layout ({@link fitNarrow}). */
export const MIN_FIT_SCALE = 0.6;

/** Below this width a letter is laid out in its column before anything is shrunk. */
export const REFLOW_BELOW_PX = 480;

/** The frame's width before this tab measured one: the `.msg` column's content box (640 − 2 × 34). */
export const LETTER_FRAME_DEFAULT_PX = 572;

/** The last frame width this tab measured: the next letter is resolved at it before its own is read. */
let lastLetterWidth: number | null = null;

/** A width step this small that crosses back to the band the letter just left is a scrollbar coming or going. */
const SCROLLBAR_STEP_PX = 24;
export const WIDE_COLUMN_PX = 700;
export const MID_FIT_SCALE = 0.75;

/**
 * The uniform scale that fits `naturalPx` of content into `columnPx` of column — 1 when it
 * already fits. Separated from {@link measure} on purpose:
 * jsdom performs no layout, so every number the measurement reads is 0 there and the fitting
 * can only be proven in a real engine — except this, which is arithmetic and watched in the
 * unit suite. A zero or negative reading (a frame not laid out, a detached document, jsdom) is
 * 1: "do not scale" is the only safe answer to "I could not measure", and it keeps this from
 * writing a transform under the unit suite.
 */

/**
 * `reflow` is the first term, and it is an answer rather than a hint: a reflowed mail has
 * already been laid out at the column's width (the reflow block in {@link FRAME_CSS}), so a
 * scale for it is a shrink applied to a document that already fits — exactly the reported
 * defect. Deliberately no "reflow first, then scale whatever still overflows" fallback: that
 * would put every mail back one long word away from 0.6, and the residual case — a genuinely
 * wide element, a data table, a code block — gets a scrollbar and stays readable. The term
 * lives HERE and not in {@link measure} so the decision is arithmetic a unit test can watch
 * fail: deleting it leaves a simple mail scaled, and the guard goes red.
 */
export function fitScale(columnPx: number, naturalPx: number, reflow = false, fitCanvas = false): number {
  if (reflow) return 1;
  if (!Number.isFinite(columnPx) || !Number.isFinite(naturalPx)) return 1;
  if (columnPx <= 0 || naturalPx <= 0) return 1;
  if (naturalPx <= columnPx) return 1;
  if (fitCanvas) return columnPx / naturalPx;
  if (columnPx < REFLOW_BELOW_PX) return 1;
  return Math.max(columnPx < WIDE_COLUMN_PX ? MID_FIT_SCALE : MIN_FIT_SCALE, columnPx / naturalPx);
}

// Fixed layout ignores the minimum width of each word. Probe the authored columns first
// on every resize, then let the browser size only the grids whose cells actually collide.
const adjustedTables = new WeakMap<HTMLTableElement, { layout: string; priority: string }>();

function fitTableColumns(doc: Document): void {
  const tables = doc.querySelectorAll("table");
  for (const table of tables) {
    const saved = adjustedTables.get(table);
    if (!saved) continue;
    table.style.setProperty("table-layout", saved.layout, saved.priority);
    adjustedTables.delete(table);
  }
  // Group layout reads before writes. The outer table does not own the nested table's cells.
  const crowded = Array.from(tables).filter(table => {
    if (doc.defaultView?.getComputedStyle(table).tableLayout !== "fixed") return false;
    for (const row of table.rows) {
      for (const cell of row.cells) if (cell.scrollWidth > cell.clientWidth) return true;
    }
    return false;
  });
  for (const table of crowded) {
    adjustedTables.set(table, {
      layout: table.style.tableLayout,
      priority: table.style.getPropertyPriority("table-layout"),
    });
    table.style.setProperty("table-layout", "auto", "important");
  }
}

/** Longer than any word a design is laid out for: a tracked link, a key, a line without spaces. */
const LONG_WORD = /\S{40,}/u;
const markedDocuments = new WeakSet<Document>();

/** Marks what holds such a word, once per document. {@link measure} lets the marked text break where it widens a letter. */
function markLongWords(doc: Document): void {
  if (markedDocuments.has(doc) || !doc.body) return;
  markedDocuments.add(doc);
  const texts = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    if (LONG_WORD.test(node.nodeValue ?? "")) node.parentElement?.setAttribute("data-ohmail-long", "");
  }
}

/**
 * The widest letter that is still fitted whole. Mail is designed at 600 to 1000 px, its insets included; what is wider
 * is a pasted sheet of data, and fitting that shrinks the sentences around it until nobody can read them. Such a letter
 * keeps its size, its sentences keep the column and the wide part is reached by scrolling sideways.
 */
const FIT_MAX_PX = 1_200;

/** A box as the frame's observer and its measurement both state it: whole CSS pixels. */
function sizeKey(w: number, h: number): string {
  return `${Math.round(w)}x${Math.round(h)}`;
}

/**
 * THE DOCUMENT'S IDENTITY — the body frame's key. Writing `srcdoc` on a frame already on screen
 * is a NAVIGATION: the element stays, and so does every document it has held, on that frame's
 * back/forward list — where WebKit keeps the render tree, the layers and the decoded pictures
 * alive, unreachable from JavaScript and invisible to a heap snapshot. Keyed on this, a
 * different document is a different ELEMENT and the browser drops the old one whole. FNV-1a
 * over the built document (bounded by {@link MAX_HTML_CHARS}); a hash and not a counter, so a
 * rebuild producing the SAME bytes keeps the frame it has rather than re-parsing the mail.
 */
export function frameIdentity(doc: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < doc.length; i++) {
    h ^= doc.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(16).padStart(8, "0")}-${doc.length}`;
}

/**
 * WHAT A MEASUREMENT READS, taken from the live state: the element and its document, the column,
 * the height last written, and the mail's box. Two equal readings mean the frame and its mail are
 * exactly as the last run left them, so {@link measure} skips the probe. Read at the END of a run
 * too, in the final state, which is the state the next run starts from.
 */
interface MeasureInputs {
  frame: HTMLIFrameElement;
  doc: Document;
  column: number;
  height: string;
  offsetHeight: number;
  scrollHeight: number;
  scrollWidth: number;
}

function measureInputs(frame: HTMLIFrameElement, doc: Document): MeasureInputs {
  const root = doc.documentElement;
  return {
    frame, doc, column: frame.clientWidth, height: frame.style.height,
    offsetHeight: root.offsetHeight, scrollHeight: root.scrollHeight, scrollWidth: root.scrollWidth,
  };
}

/** The most a frame grows past its letter's own box: a last line or a margin that hangs out of it. */
const GROW_MAX_PX = 240;

/** A coloured box with words in it is a button or a line of a table up to this height, and a letter's ground above it. */
const BUTTON_MAX_PX = 96;

/** Every character a preview is padded with, beside white space: none of them can be read. */
const READABLE = /[^\s\u00ad\u034f\u061c\u180e\u200b-\u200f\u2060-\u206f\ufeff]/;
const PICTURES = "img, svg, canvas, video, hr, input, button, select, textarea";

/**
 * Whether anything to read or look at reaches below `edge`: a line, a picture, a small or empty box that draws
 * something, a larger one's border or picture and, with `behind`, those of the letter's ground too. A larger box's
 * colour is none: a letter as tall as its window ends in an empty strip of it. Read from the end; a letter too long to look
 * through counts as one that has something there.
 */
function reachesBelow(doc: Document, edge: number, behind: boolean): boolean {
  const { scrollTop, clientWidth } = doc.documentElement;
  const below = (box: CssRect) => box.bottom + scrollTop > edge && box.right > 0 && box.left < clientWidth;
  const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  while (walk.lastChild()) { /* descend to the last leaf */ }
  const range = doc.createRange();
  let left = MAX_FRAME_ELEMENTS * 2;
  for (let node: Node | null = walk.currentNode; node && node !== doc.body; node = walk.previousNode()) {
    if (--left < 0) return true;
    const text = node.nodeType === Node.TEXT_NODE;
    const el = text ? node.parentElement! : node as Element;
    if (text) {
      if (!READABLE.test(node.nodeValue!)) continue;
      range.selectNodeContents(node);
      if (!Array.from(range.getClientRects()).some(below)) continue;
    } else if (!below(cssRect(el)) || !(el.matches(PICTURES) || draws(el, behind))) continue;
    // Hidden, or in a closed section, whose lines keep their places. Words can be seen without a box around them.
    if (el.getClientRects().length > 0 && el.checkVisibility?.({ checkVisibilityCSS: true }) === false) continue;
    return true;
  }
  return false;
}

function draws(el: Element, behind: boolean): boolean {
  const { height } = cssRect(el);
  // A button, a barcode, a coloured band; and at the other end the letter's ground, as tall as its window.
  const own = height < BUTTON_MAX_PX || (!READABLE.test(el.textContent ?? "") && !el.querySelector(PICTURES));
  const ground = height >= el.ownerDocument.documentElement.clientHeight;
  const style = getComputedStyle(el);
  if (own && style.backgroundColor !== "rgba(0, 0, 0, 0)") return true;
  return (behind || own || !ground) && (style.backgroundImage !== "none" || style.borderWidth !== "0px" || style.outlineStyle !== "none"
    || ["::before", "::after"].some((part) => !["none", "normal", ""].includes(getComputedStyle(el, part).content)));
}

/**
 * THE LETTER'S FRAME DOES NOT SCROLL BY ITSELF where a few pixels are all it could scroll by: on a phone such a frame
 * takes the finger and the page stands still. With nothing to see below its edge it is clipped there; what hangs out by
 * a little gets the room; anything more keeps the frame's own scrolling.
 */
function settleFrame(frame: HTMLIFrameElement, doc: Document): void {
  const root = doc.documentElement;
  // WebKit hands the letter its frame's new height only after this task: measured by the old one it would grow twice.
  const edge = () => Math.max(root.clientHeight, frame.clientHeight);
  const own = edge();
  const rest = root.scrollHeight - own;
  if (rest <= 0 || !doc.body || root.hasAttribute("data-ohmail-fitclip")) return;
  if (reachesBelow(doc, own, true)) {
    const height = frame.clientHeight + rest;
    if (rest > GROW_MAX_PX || height > MAX_FRAME_PX) return;
    frame.style.height = `${height}px`;
    // What a letter sizes by its window has grown with the frame and hangs out by as much again.
    if (root.scrollHeight <= edge() || reachesBelow(doc, edge(), false)) return;
  }
  root.setAttribute("data-ohmail-fitclip", "");
}

function sameMeasureInputs(a: MeasureInputs | null, b: MeasureInputs): boolean {
  return a !== null && a.frame === b.frame && a.doc === b.doc && a.column === b.column
    && a.height === b.height && a.offsetHeight === b.offsetHeight
    && a.scrollHeight === b.scrollHeight && a.scrollWidth === b.scrollWidth;
}

/**
 * THE SCROLLABLE ANCESTORS OF THE FRAME, nearest first, plus the document scroller. {@link measure} sizes the frame
 * by briefly SHRINKING it to {@link PROBE_PX}. Anything that scrolls above the frame — the reading pane, the app
 * column, the page itself — has its own `scrollHeight` drop by the difference the instant the frame shrinks, and the
 * browser clamps that element's `scrollTop` to the new, smaller maximum during the forced layout the probe read
 * triggers. Restoring the frame's height does NOT unclamp it.
 */

/**
 * These are the elements whose `scrollTop` the probe must capture and put back, or a reader who has scrolled down is
 * yanked toward the top on every reflow: every remote image that loads, every column resize. jsdom performs no
 * layout, so `scrollHeight`/`clientHeight` are both 0 there and this returns `[]` — the whole preservation is a no-op
 * under the unit suite and only does work in a real engine, which is why #95's acceptance is a browser check, not a
 * jsdom one.
 */
function scrollAncestors(el: Element): Element[] {
  const out: Element[] = [];
  let node: Element | null = el.parentElement;
  while (node) {
    const oy = getComputedStyle(node).overflowY;
    if (
      (oy === "auto" || oy === "scroll" || oy === "overlay") &&
      node.scrollHeight > node.clientHeight
    ) {
      out.push(node);
    }
    node = node.parentElement;
  }
  const se = el.ownerDocument.scrollingElement;
  if (se && !out.includes(se) && se.scrollHeight > se.clientHeight) out.push(se);
  return out;
}

interface FormatPosition {
  port: Element;
  top: number;
  text?: { key: string; occurrence: number; offset: number };
}

/** The panel's readable edge lies below a sticky heading that can cover its scrollport. */
function formatReadingLine(port: Element): number {
  const top = cssRect(port).top;
  const head = port.querySelector(".oh-readinghead");
  return head && getComputedStyle(head).position === "sticky"
    ? Math.max(top, cssRect(head).bottom)
    : top;
}

function* formatFragments(root: Element) {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const occurrences = new Map<string, number>();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest("style, script, button, [aria-hidden='true']")) continue;
    const key = node.textContent?.trim().replace(/\s+/g, " ").slice(0, 120);
    if (!key) continue;
    const box = cssRect(parent);
    if (box.height === 0 || box.width === 0) continue;
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);
    yield { key, occurrence, top: box.top, bottom: box.bottom };
  }
}

function formatPosition(shell: Element, frame: HTMLIFrameElement | null): FormatPosition | undefined {
  const port = scrollAncestors(shell)[0];
  if (!port) return;
  const position: FormatPosition = { port, top: port.scrollTop };
  const root = frame ? frame.contentDocument?.body : shell;
  if (!root) return position;
  const line = formatReadingLine(port);
  const bottom = cssRect(port).bottom;
  const shift = frame ? cssRect(frame).top : 0;
  for (const fragment of formatFragments(root)) {
    if (fragment.bottom + shift <= line || fragment.top + shift >= bottom) continue;
    position.text = { key: fragment.key, occurrence: fragment.occurrence, offset: fragment.top + shift - line };
    break;
  }
  return position;
}

function restoreFormatPosition(position: FormatPosition, shell: Element, frame: HTMLIFrameElement | null): void {
  const { port, text } = position;
  const root = frame ? frame.contentDocument?.body : shell;
  if (root && text) {
    for (const fragment of formatFragments(root)) {
      if (fragment.key !== text.key || fragment.occurrence !== text.occurrence) continue;
      const shift = frame ? cssRect(frame).top : 0;
      const offset = Math.max(text.offset, 1 - (fragment.bottom - fragment.top));
      scrollProgrammatically(port, port.scrollTop + fragment.top + shift - formatReadingLine(port) - offset);
      return;
    }
  }
  scrollProgrammatically(port, position.top);
}

/**
 * WHAT THE BAR SAYS ABOUT WHAT WAS REFUSED — composed once, read twice. The bar above a framed message and the glyph
 * in a stream card's head state the SAME fact from the SAME terms, and this is the one place the sentences are
 * chosen, so the two can never disagree. `lead` is the images-or-beacons sentence, `hit` the "one of them is a
 * tracking pixel" that rides inside an images sentence (the bar sets it in the accent), `sheet` the stylesheet
 * sentence, said LAST, ALWAYS: the browser-level test of the bar reads the FIRST number in it and holds that against
 * the remote images the message names, and a stylesheet count in front would make that guard measure the wrong thing.
 * `spaceBeforeSheet` is the bar's exact separator rule — a space whenever the message named remote images, even where
 * the loaded modes left `lead` unsaid.
 */

/**
 * `pixelSaid` is whether the lead sentence itself is a beacon sentence, kept as a fact rather than re-derived from
 * the strings: the caption a host shows is decided from it, and a string comparison against a translated sentence is
 * not a decision. Every member reads `COPY`, so the answer follows the active catalogue like the bar always did.
 */
interface BlockedSaid {
  lead: string | null;
  pixelSaid: boolean;
  hit: string | null;
  sheet: string | null;
  spaceBeforeSheet: boolean;
}

function sayBlocked(t: {
  remoteCount: number;
  sheetCount: number;
  pixels: number;
  remoteShown: boolean;
  pixelsRefused: number;
}): BlockedSaid {
  const { remoteCount, sheetCount, pixels, remoteShown, pixelsRefused } = t;
  let lead: string | null = null;
  let pixelSaid = false;
  if (remoteCount > 0) {
    if (remoteShown) {
      /* The pictures are on screen; only the refused beacons are left to report. */
      if (pixelsRefused > 0) {
        lead = pixelsRefused === 1 ? COPY.pixelOnly : COPY.pixelsRefusedMany(pixelsRefused);
        pixelSaid = true;
      }
    } else if (remoteCount === pixels && pixels > 0) {
      lead = COPY.pixelOnly;
      pixelSaid = true;
    } else {
      lead = remoteCount === 1 ? COPY.blockedOne : COPY.blockedMany(remoteCount);
    }
  }
  const hit =
    !remoteShown && pixels > 0 && remoteCount !== pixels
      ? pixels === 1 ? COPY.pixelOne : COPY.pixelMany(pixels)
      : null;
  const sheet =
    sheetCount > 0 ? (sheetCount === 1 ? COPY.sheetOne : COPY.sheetMany(sheetCount)) : null;
  return { lead, pixelSaid, hit, sheet, spaceBeforeSheet: remoteCount > 0 };
}

function noticeOf(said: BlockedSaid): BlockNotice | null {
  const { lead, hit, sheet, pixelSaid } = said;
  if (lead === null && hit === null && sheet === null) return null;
  const kind: NoticeKind = pixelSaid || hit !== null ? "pixel" : lead !== null ? "images" : "sheet";
  return {
    kind,
    caption: COPY[CAPTION_KEY[kind]],
    text: [lead, hit, sheet].filter((word): word is string => word !== null).join(" "),
  };
}

/** Describe what a closed preview keeps out, without mounting a document or offering to load it. */
export function previewBlockNotice(
  html: string,
  scope?: { engine: NonNullable<ReturnType<typeof useEngineOrNull>>; messageId: string; locale: string },
): BlockNotice | null {
  if (scope) return cachedMailPreview(scope.engine, { ...scope, html }, () => blockNoticeOf(html));
  return blockNoticeOf(html);
}

function blockNoticeOf(html: string): BlockNotice | null {
  const { blocked, sheets } = sanitizeMailHtml(html);
  const pixels = blocked.filter((asset) => asset.pixel).length;
  return noticeOf(sayBlocked({ remoteCount: blocked.length, sheetCount: sheets.length, pixels, remoteShown: false, pixelsRefused: 0 }));
}

/** Stable empties for the renders where there is no sanitized document to read them from. */
const NO_SETTLED_CIDS: ReadonlySet<string> = new Set();
/** The document names no embedded part, so which parts have settled does not change it. */
const citesNoPart = (made: { state: string; cids?: readonly string[] } | null | undefined): boolean =>
  made != null && made.state === "ok" && made.cids?.length === 0;
const NO_ASSETS: readonly BlockedAsset[] = [];
const NO_SHEETS: readonly string[] = [];
const NO_LINKS: readonly string[] = [];

// ── the component ──────────────────────────────────────────────────────────────────────

/**
 * ONE OF THE BODY'S OWN CONTROLS, FOR A HOST THAT DRAWS THEM ITSELF ({@link MessageBodyProps.onControls}): "Show
 * images", the dark toggle, the flip between the app's type and the sender's layout, and a framed letter's folded
 * history. What it says, what state it is in, and what a press does; never how it looks.
 */
export interface BodyControl {
  readonly id: "pictures" | "adapt" | "design" | "history";
  readonly label: string;
  readonly title?: string;
  /** `aria-pressed`, for the two toggles. */
  readonly pressed?: boolean;
  /** `aria-expanded` and `aria-controls`, for the history. */
  readonly expanded?: boolean;
  readonly controls?: string;
  /** Where the history stands: before the letter or after it. */
  readonly at?: "leading" | "trailing";
  readonly onPress: () => void;
}

export interface MessageBodyProps {
  /**
   * WHICH MESSAGE THIS IS — carried only so the dark-viewer "original" override can be
   * remembered PER MESSAGE. Absent ⇒ the override still works for the session but is not
   * persisted (the desktop shell, a bare test mount). It also keys the per-engine document cache
   * and the quoted-history fold; absent ⇒ uncached.
   */
  messageId?: string;
  /** The sensitivity-redacted text part. Always present; the fallback when there is no html. */
  text: string;
  /** The stored `text/html` part, or `null`. Sensitive mail stores none (pipeline.ts). */
  html?: string | null;
  /** The message's subject: a forward's prefix ("WG:", "Fwd:") keeps the message it forwards out of the history fold. */
  subject?: string | null;
  envelope?: QuotedHint["envelope"];
  onOpenEnvelope?: (event?: { currentTarget: EventTarget | null }) => void;
  /** Whether the reader has already consented to remote content for THIS message. */
  remoteLoaded?: boolean;
  /**
   * Turn a sender's image url into one this app may load. Absent ⇒ there is no way to load
   * an image, so no button is offered — the demo build, and any client with no API behind it.
   *
   * It must mint a SAME-ORIGIN url, because the frame's policy is derived from it: what the
   * url's origin and path are is what {@link proxyImgSource} writes into `img-src`, and a
   * function this file cannot read a source out of is treated as absent in every position.
   */
  imageProxy?: (((url: string) => string) & { resolveImage?: ResolveImage }) | null;
  /** Called when the reader asks for images. Absent ⇒ no button. */
  onLoadRemote?: () => void;
  /**
   * THE ACCOUNT'S PIXEL SWITCH (mail 0072). `false` — the default, and what every caller without a
   * remote-images chrome passes — keeps a classified beacon blanked in every mode. `true` lets it
   * ride the proxy with the pictures. See {@link SanitizeOptions.loadPixels}; it is inert without
   * {@link imageProxy}.
   */
  loadTrackingPixels?: boolean;
  /**
   * The message's embedded images, `contentId → URL` (its object URL, or a `data:` URI) — see
   * {@link SanitizeOptions.cidImages}, which is where this goes verbatim. Absent ⇒ every
   * `cid:` image stays a blanked box, which is what the demo and any client without an
   * attachment service render. The map's IDENTITY is a memo dependency: hand a stable
   * reference between arrivals (the engine's `inlineImagesOf` does) or the mail re-sanitizes
   * per render.
   */
  cidImages?: ReadonlyMap<string, string>;
  /**
   * Remote pictures this client has already fetched, as `data:` URIs keyed by the sender's url
   * — {@link SanitizeOptions.resolvedRemoteImages} verbatim. Supplied only by a door with no
   * origin to name in a `src`; everywhere else {@link imageProxy} does the work and this is
   * absent, which is what keeps the hosted rendering byte-identical.
   */
  resolvedRemoteImages?: ReadonlyMap<string, string>;
  /**
   * ASK FOR THE PICTURES THE FRAME IS SHOWING BLANKED — {@link onCidImages}'s twin, and it
   * carries the same contract: called with the urls this rendering could show and cannot yet,
   * termination by the list draining rather than by state here, and a re-fire with an unchanged
   * list is a cheap no-op by the callee's contract.
   *
   * Beacons are never in the list. That is not politeness to the callee: it is the pixel rule,
   * and putting a classified beacon in a list whose only purpose is "fetch these" would be the
   * one way this seam could become a tracker's road back.
   */
  onRemoteImages?: (urls: string[]) => void;
  /**
   * Called — from an effect, never during render — with the Content-IDs this rendering
   * references and cannot resolve, in document order, so the shell can fetch exactly those
   * parts. Fired for the frame AND for the frameless rendering with structure (its image runs
   * draw the resolved bytes in place); only the text-part fallback stays silent — it draws no
   * images, and the strip lists the parts there. Not called when everything resolved, which is
   * what terminates the loop: fetch → map grows → re-sanitize → nothing unresolved → silence.
   * Repeat calls with the same ids must be cheap; the engine's single-flight and its refusal
   * to re-ask a failed part are what this leans on.
   */
  onCidImages?: (contentIds: string[]) => Promise<void> | void;
  /**
   * How this message is actually being drawn, reported to whoever mounted the component. `"prose"` is the frameless
   * path — {@link BodyText} in the app's own type, drawing no images at all (`img` is absent from the walker's
   * allow-list); `"framed"` is the sandboxed `srcdoc`, where the sender's html paints its own pictures. A callback
   * and not a prop the caller computes, because the caller cannot: the classification is a field of
   * `sanitizeMailHtml`'s result, a pass this component already runs and memoizes — running it again in the pane for
   * one boolean would sanitize every message twice per render — and two of the three terms are this component's own
   * anyway (an empty text part, and the reader's per-mount "Show original").
   */

  /**
   * It exists for the attachment strip: frameless drawing no images means a `cid:` picture is on screen NOWHERE
   * unless the strip lists it, and the strip is a sibling of this component. Optional; surfaces without that problem
   * omit it. Fired after mount and on every change, never during render.
   */
  onRenderMode?: (mode: "prose" | "framed") => void;
  /**
   * THE HOST STATES THE BLOCKING DISCLOSURE ITSELF — and this component then does not. Present, it is called (from an
   * effect, never during render) with what this message had refused and how that is said — the caption a meta line
   * shows and the whole sentence behind it (`BlockNotice`) — or `null` when nothing was refused. Every surface that
   * mounts this viewer passes it and puts the fact in its own meta line as a glyph — the reading stream's card head,
   * the message header the reading pane and a conversation panel share, the Screener card's line
   * (`test/block-notice-surfaces.test.tsx` is the census) — and the bar here keeps only the controls it still owns
   * ("Show images", the dark toggle), with no sentence and no box around them. Absent — a bare mount with no meta
   * line to carry the fact — the bar says the sentence exactly as it always has.
   */

  /**
   * The fact is stated in every case; what moves is where. A callback and not a value the host computes, for the
   * reason `onRenderMode` is one: the terms are fields of the sanitize pass this component already runs, and asking
   * for them from outside would sanitize every message twice. The reported object is rebuilt only when one of its
   * three strings changes, so a host that stores it re-renders once per real change.
   */
  onNotice?: (notice: BlockNotice | null) => void;
  /**
   * WHERE THE DARK TOGGLE STANDS when the host has a header row for it. Present (even `null` while the host's ref is
   * still unset) means the host takes the toggle: "Original" renders into this element through a portal, in flow
   * beside the host's date, and leaves the bar. A held Screener card passes it — above a narrow framed mail the
   * toggle otherwise sat on the card's corner. Absent, the toggle stays in the bar.
   */
  adaptSlot?: HTMLElement | null;
  /**
   * THE SCHEME THE HOST DRAWS IN, where it knows it without a theme provider above this component. Present, it is
   * the answer; absent, the provider's, and light without one.
   */
  scheme?: "light" | "dark";
  /**
   * THE SCOPE the per-message "original" choice is kept under, handed by whoever mounts the body: today's views
   * their shell's, the reader its host's. Every mount hands it, and the body looks nobody up and takes no default:
   * handed `null`, the choice holds for the mount alone and nothing is stored.
   */
  owner: string | null;
  /**
   * THE HOST DRAWS THE BODY'S CONTROLS. Present, the body draws none of its four controls ("Show images", the dark
   * toggle, the flip, the history) and reports them here instead, from an effect, never during render, and again only
   * when one of them changes. Absent, it draws them as it always has.
   */
  onControls?: (controls: readonly BodyControl[]) => void;
  /**
   * THE LOOK OF THE SHEET IT STANDS ON. `"sheet"` sets the body in the measures and on the ground of the reader's
   * sheet (`message-body-sheet.css`). In the conversation reader, the paper lines up with the text column.
   */
  look?: "sheet" | "reader";
  /** Draw fixed layouts at their design width and fit the result in a full reading view. */
  fitDesign?: boolean;
  /** Lets the conversation keep its landing in the same layout pass that fits the frame. */
  onBodyLayout?: () => void;
}

/**
 * FALSE ON THE SERVER AND WHILE HYDRATING, TRUE ON THE CLIENT — `useSyncExternalStore` over a store
 * that never changes, so React itself decides which snapshot a render reads.
 */
const NO_SUBSCRIPTION = () => () => {};
function useHydrated(): boolean {
  return useSyncExternalStore(NO_SUBSCRIPTION, () => true, () => false);
}

/**
 * ONE COMPONENT, EVERY SURFACE THAT RENDERS A MESSAGE. `BodyText`'s header says why: "the
 * fix landing on the pane while the thread below it keeps dumping raw text is a shape this
 * repo has shipped five times". The plain-text path is delegated to `BodyText` verbatim
 * rather than reimplemented, so a message with no html renders exactly as it does today.
 */
export function MessageBody({
  messageId,
  text,
  html,
  subject = null,
  envelope,
  onOpenEnvelope,
  remoteLoaded = false,
  imageProxy = null,
  onLoadRemote,
  loadTrackingPixels = false,
  cidImages,
  resolvedRemoteImages,
  onRemoteImages,
  onCidImages,
  onRenderMode,
  onNotice,
  adaptSlot,
  scheme,
  owner,
  onControls,
  look,
  fitDesign = look === "reader",
  onBodyLayout,
}: MessageBodyProps) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  /**
   * WHICH DOCUMENT THE FRAME ON SCREEN HAS ACTUALLY LOADED — the `frameKey` of it, not a bare
   * "did something load once". This was a boolean, and a boolean cannot answer the question the
   * effects below ask now that a new document arrives as a NEW ELEMENT: between the commit that
   * mounts the fresh frame and its `load`, the element is there and its document is the empty
   * one the browser starts every frame with. Measuring THAT writes a 120 px frame and forgets
   * the mail's height; a boolean left over from the previous document says it is fine to.
   */
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  /**
   * The last height this component measured, carried across the element swap. The frame is a new
   * element per document, so its inline height starts unset and the sheet would collapse to the
   * stylesheet's 120 px floor for the fraction of a second before the new mail measures — a jump
   * on every message opened. Reinstating the previous height keeps the swap as motionless as the
   * navigation it replaces.
   */
  const heightRef = useRef<string>("");
  /** What the last measurement left behind, read back at the top of the next one. */
  const lastMeasure = useRef<MeasureInputs | null>(null);

  /**
   * DARK VIEWING — READ THE THEME, LET THE READER OVERRIDE IT PER MESSAGE: `useOptionalTheme` and not `useTheme`:
   * this component renders bare (the desktop shell, `test/message-body.test.ts`), and `null` there means light, the
   * same default the provider itself starts from. The transform only ever engages in a dark theme. A message can be
   * dropped back to its original light rendering — a dark-mode invert is a lightness transform, and some mail (a
   * poster, a logo-heavy newsletter) is worse for it. That decision is per message and remembered:
   * `usePersistedIdSet` holds the ids the reader chose to keep original, in one capped key per account. Without a
   * `messageId` the override is session-only, which is the right amount for a surface that cannot name the message.
   */
  const theme = useOptionalTheme();
  const themeDark = (scheme ?? theme?.resolved) === "dark";
  /* Kept under the scope its mount hands it; handed none, the choice holds for the mount alone. */
  const overrides = usePersistedIdSet(owner == null ? null : mailOriginalKey(owner));
  const [sessionOriginal, setSessionOriginal] = useState(false);
  const original = messageId ? overrides.has(messageId) : sessionOriginal;
  const setOriginal = useCallback(
    (on: boolean) => {
      if (messageId) overrides.set(messageId, on);
      else setSessionOriginal(on);
    },
    [messageId, overrides],
  );
  /**
   * "SHOW ORIGINAL" — THE FRAME, ON REQUEST, FOR MAIL THAT DECLARES NO CANVAS: SESSION-ONLY AND PER MOUNT, which is
   * the opposite of the dark override above and is deliberate. The dark choice is about a PROPERTY OF THE SENDER —
   * their poster inverts badly, and it will invert badly every time — so it is remembered across reloads. This one is
   * about a moment: "I want to see how this particular message was laid out, now". Persisting it would accumulate a
   * set of messages that quietly opt out of the app's own typography for ever, which is the default this component
   * was just rearranged to establish. It resets when `messageId` changes so that selecting the next message does not
   * inherit the last one's answer.
   */
  const [showOriginal, setShowOriginal] = useState(false);
  const formatAnchor = useRef<FormatPosition | undefined>(undefined);
  const toggleFormat = useCallback(() => {
    if (shellRef.current) formatAnchor.current = formatPosition(shellRef.current, frameRef.current);
    setShowOriginal(!showOriginal);
  }, [showOriginal]);
  const restoreFormat = useCallback(() => {
    const position = formatAnchor.current;
    const shell = shellRef.current;
    if (!position || !shell) return;
    formatAnchor.current = undefined;
    restoreFormatPosition(position, shell, frameRef.current);
  }, []);
  useEffect(() => {
    formatAnchor.current = undefined;
    setShowOriginal(false);
  }, [messageId]);
  /**
   * The transform is WANTED when the theme is dark and the reader has not asked for the
   * original. Whether it is actually APPLIED is `dark` below, which adds the third condition:
   * the mail has to be light enough to be worth inverting. Two names because the difference
   * matters — this one is the reader's intent, and it survives opening a mail the transform
   * declines to touch.
   */
  const darkWanted = themeDark && !original;
  /**
   * FIRST CLIENT RENDER MUST MATCH THE SERVER RENDER, OR REACT THROWS AWAY THE TREE. `"use client"` does not mean
   * "client only" — Next executes this component on the server for the first paint, where {@link sanitizerAvailable}
   * is false and the text fallback renders. Deciding straight off `sanitizerAvailable()` would make the client's
   * FIRST render a frame where the server sent a paragraph, which is a hydration mismatch: React 18 discards the
   * subtree and re-renders it client-side, and logs an error doing it. So the frame appears on the render AFTER
   * hydration, deliberately ({@link useHydrated}): a hydration reads the server's answer first, and every other client
   * render — a view the shell mounts, a card the stream shows again — builds the frame in its first render, with no
   * extra one. The practical flash is none either way, because the body is hydrated by an engine that only exists in
   * the browser — `html` is null during every real server render.
   */
  const mounted = useHydrated();

  /**
   * THE FRAME'S OWN WIDTH, which the sender's width conditions are decided at (`letterMediaAt`): the shell's
   * (`.mb` has no padding, and the sheet and the frame are all of it), read before paint and on every resize.
   * The letter is resolved again only when the width crosses one of its own thresholds (`letterBand`), so a
   * letter with none is never rebuilt, and a crossing a scrollbar caused by the last one is not taken back.
   */
  const [mediaWidth, setMediaWidth] = useState(() => lastLetterWidth ?? LETTER_FRAME_DEFAULT_PX);
  const bands = useRef<{ breaks: readonly LetterBreak[]; at: number } | null>(null);
  const widthGuard = useRef<{ width: number | null; left: number | null }>({ width: null, left: null });

  /**
   * THE POLICY AND THE REWRITE ARE THE SAME DECISION, SO THEY READ ONE VALUE: {@link proxyImgSource} answers "can
   * this file state, truthfully, where a consented image comes from?" — and a `null` there is not a detail of the
   * CSP. It is the answer to whether the proxy may be used AT ALL. A document whose `<img src>` was rewritten through
   * a proxy the policy then refuses is a broken picture, and — worse — a blocked-content bar that has already counted
   * that image as loaded. So the source is computed from the PROP rather than from the consented proxy, and every
   * place the proxy is offered or used is gated on it: the sanitizer's rewrite, the frame's policy, and the "Show
   * images" button.
   */

  /**
   * Not reachable in a shipped build — `next.config.mjs` fails the build if the api base is ever an absolute origin,
   * so the minted url is always same-origin — which is precisely why it is wired as one value instead of three checks
   * that could disagree later.
   */
  const imgSource = useMemo(
    () =>
      imageProxy && typeof window !== "undefined"
        ? proxyImgSource(imageProxy, window.location.origin)
        : null,
    [imageProxy],
  );
  /* A host that brings the bytes itself (`resolveImage`) needs no source: the frame is handed `data:` pictures alone,
     which its policy admits everywhere, and the window's own origin may be one no policy can name. */
  const canDraw = imgSource !== null || (imageProxy?.resolveImage !== undefined && imageProxy(CSP_PROBE_URL) !== "");
  const proxy = remoteLoaded && canDraw ? imageProxy : null;
  const reader = look === "reader";
  const [finishedParts, setFinishedParts] = useState<{
    messageId: typeof messageId; html: typeof html; ids: ReadonlySet<string>;
  }>();
  const finishedHere = finishedParts && finishedParts.messageId === messageId && finishedParts.html === html
    ? finishedParts.ids
    : undefined;
  const settledCids = reader && onCidImages ? finishedHere ?? NO_SETTLED_CIDS : undefined;

  // `text` is null on a body the mirror has not loaded, whatever its type says; read it as empty.
  const hasText = (text ?? "").trim().length > 0;
  // The prose sink's half of the walk's gate: the same map's values, so `BodyText` draws a `blob:`
  // only when it is this message's own (see `inlineImageAdmitted`).
  const ownImages = useMemo(() => ownImagesOf(cidImages), [cidImages]);
  /**
   * THE DOCUMENT IS KEPT PER ENGINE (`mail-doc-cache.ts`): a card or a pane that shows a message
   * again reads its document back instead of sanitizing it again, in the same render. No engine (a
   * bare mount) or no message id (a live Junk window card) is the uncached path, as before.
   */
  const engine = useEngineOrNull();
  /* Where a marked link asks before it opens: the desktop shell asks in its own window (its links
     interception is on), every other page in a tab of its own (`link-ask.ts`). */
  const askInPage = !externalLinksEnabled();
  const linkWarningPath = useContext(LinkWarningPathContext);
  const askHref = askInPage && linkWarningPath
    ? (url: string) => linkWarningHref(linkWarningPath, url, bodyFormatLocale())
    : undefined;
  /** The ask every `BodyText` below draws with — whichever way the letter renders, its links ask the same. */
  const asking = { askPage: askInPage ? proseAskPage : undefined, askHref };
  const mail = useMemo(() => {
    if (!html) return null;
    // `historyAt`: the html's own reading of its quoted history, which the text part rendered instead follows.
    if (!mounted || !sanitizerAvailable()) return { state: "unsupported" as const, historyAt: "unread" as QuotedVerdict };
    const cache = engine && messageId ? mailDocCacheFor<ReturnType<typeof sanitizeView>>(engine) : null;
    const inputs: MailDocInputs = {
      messageId: messageId ?? "", html, proxied: proxy !== null, imgSource, cidImages,
      loadPixels: loadTrackingPixels, hasText, darkWanted, forward: isForwardSubject(subject), envelope, askInPage, reader, fitDesign, settledCids, frameWidth: mediaWidth,
    };
    /* A DOCUMENT THAT CITES NO EMBEDDED PART reads the same whatever parts have settled, so it is kept once, under
       none settled: the letter a key lands on, and the one it leaves, ask for no part while they preview, and each
       walk past a letter otherwise drew its document again. */
    const bare: MailDocInputs = { ...inputs, settledCids: undefined };
    const citesNone = cache?.read(bare);
    if (citesNone && citesNoPart(citesNone.value)) return citesNone.value;
    const kept = cache?.read(inputs);
    if (kept) return kept.value;
    const made = sanitizeView(html);
    cache?.write(citesNoPart(made) ? bare : inputs, made, made && made.state === "ok" ? made.doc.length : html.length,
      made && made.state === "ok" ? { width: made.frameWidth, breaks: made.breaks } : undefined);
    return made;
  // The pass itself, unchanged — what the cache keeps.
  function sanitizeView(html: string) {
    // The length first, so a part past it is parsed by nobody; then the tree the first parse in
    // `sanitizeMailHtml` would build, counted under a budget before anything else parses it.
    if (html.length > MAX_HTML_CHARS || !treeWithin(html, { elements: MAX_PARSE_ELEMENTS }).fits) {
      return { state: "oversize" as const, historyAt: unrenderedHtmlVerdict(html, subject, envelope) };
    }
    let made: SanitizedMail;
    try {
      made = sanitizeMailHtml(html, {
        imageProxy: proxy, cidImages, loadPixels: loadTrackingPixels, history: true, subject, envelope, askInPage,
        frame: { width: mediaWidth }, reserveImages: reader, settledCids,
      });
    } catch {
      // Hostile mail never takes the view down: this one letter is shown as its text, with the reason.
      console.warn("ohmail: letter_unreadable, shown as text", { chars: html.length, step: "sanitize" });
      return { state: "unsupported" as const, historyAt: "unread" as QuotedVerdict };
    }
    const {
      html: clean, blocked, sheets, oversize, light, reflow, prose, rich, paper, canvasPaper, ink, cids, links, asks, fold, foldPaper = null, historyAt = "unread",
    } = made;
    // A message too large to neutralise renders as TEXT, with a reason. Never as a blank
    // frame, and never by taking however long the neutralising would have taken.
    if (oversize) return { state: "oversize" as const, historyAt: "unread" as QuotedVerdict };
    if (clean.trim().length === 0) return null;
    const keepColours = fitDesign && made.tableColours;
    const adaptLight = light && !keepColours;
    const docOpts = {
      // `proxy` is non-null exactly when the reader has consented AND a source could be
      // stated, so this is the one value both the rewrite and the policy were decided from.
      imgSource: proxy ? imgSource : null,
      dark: darkWanted && adaptLight,
      // Baked in, never toggled: unlike `dark` this is a property of the document rather than
      // of the theme, so it can only change when `html` changes — and that already rebuilds
      // the frame. See `isRigidLayout` for what decides it.
      reflow: reflow && !(fitDesign && made.tableCanvas),
      // Continue a designed canvas's ground through the gutters. Ordinary letters keep the
      // normal paper treatment. A light paper is inverted with the designed canvas.
      paper: paper ?? null,
      canvasPaper: fitDesign ? canvasPaper : null,
      // The body's own ink on a dark page it reads on, or ohmail's light ink on a dark page that names
      // none and where no element paints a background (`letterPaperOf`); else the frame's.
      ink: ink ?? null,
      reader,
      fitDesign,
    };
    const doc = buildMailDocument(clean, docOpts);
    // The same document with its quoted history cut out: the frame's folded state, read as its own letter.
    const foldLight = (foldPaper?.light ?? light) && !keepColours;
    const foldDoc = fold
      ? buildMailDocument(fold.html, {
          ...docOpts,
          dark: darkWanted && foldLight,
          paper: foldPaper?.paper ?? null,
          canvasPaper: fitDesign && !prose ? foldPaper?.page : null,
          ink: foldPaper?.ink ?? null,
        })
      : null;
    // Counted over `doc`, the string the frame parses, never over `clean`. Past one frame a letter
    // keeps its own path (the walk, else the text part) and loses only the flip to its layout; a
    // designed mail, or a letter with no text part, renders as text.
    const fits = treeWithin(doc, { elements: MAX_FRAME_ELEMENTS, textChars: MAX_FRAME_TEXT_CHARS }).fits;
    if (!fits && (!prose || !hasText)) return { state: "oversize" as const, historyAt };
    return {
      state: "ok" as const,
      /**
       * IS THERE ANYTHING TO ADAPT? Mail the sender already drew dark is left alone — see
       * `letterPaperOf`. It travels with the sanitized result rather than being
       * recomputed by the component, because it is a reading of THIS document and the
       * component would otherwise have to re-parse the html to ask. The folded document has its own.
       */
      light: adaptLight,
      foldLight,
      /** The width this document was resolved at, and the widths that would resolve it differently. */
      frameWidth: made.frameWidth ?? mediaWidth,
      breaks: made.breaks ?? [],
      /**
       * IS THIS A LETTER? Decided in the same pass as `light` and `reflow` and carried the same
       * way — see {@link isRigidLayout}. The RENDER branch that reads it is at the bottom of this
       * component, and it adds two terms this classifier cannot see: a non-empty text part, and
       * no remote picture the reader has already consented to. Both are stated there.
       */
      prose,
      /**
       * THE LETTER'S OWN STRUCTURE, walked out of the sanitized document — see
       * {@link SanitizedMail.rich}. Handed to `BodyText` on the prose path; `null` falls back
       * to the text part there, which was the whole of the prose rendering before the walker.
       */
      rich,
      // `darkWanted && light` is baked in for the FIRST paint (no flash), then never rebuilt:
      // every later flip goes through the toggleAttribute effect below. It is deliberately NOT
      // a dep — rebuilding the srcdoc on a theme change would re-parse and re-measure the whole
      // mail, which is exactly what the attribute mechanism exists to avoid. A rebuild driven
      // by a real dep (html/proxy/mount) reads the current value here, so the two never diverge.
      doc,
      /** This document's own name — see {@link frameIdentity}. It is the frame element's key. */
      frameKey: frameIdentity(doc),
      /** Whether the frame may be offered at all: its document's tree fits {@link MAX_FRAME_ELEMENTS}. */
      frameFits: fits,
      blocked,
      sheets,
      /** The unresolved `cid:` references — what the request effect below reports upward. */
      cids,
      /** The frame's http(s) links, reported while the frame is on screen. */
      links,
      /** The marked ones among them, which the desktop shell asks about before it opens one. */
      asks,
      /** The quoted history's cut (`quoted-fold.ts`): the folded document and its own lists. */
      fold,
      historyAt,
      foldDoc,
      foldKey: foldDoc === null ? null : frameIdentity(foldDoc),
    };
  }
    // `darkWanted` is intentionally omitted — it is applied live via toggleAttribute, never by
    // rebuilding the frame; see the note on `doc` above. `cidImages` IS a dep: an arrived
    // embedded image can only reach the frame through a rebuild, and its identity moves once
    // per arrival batch (the engine replaces the map, never mutates it). `imgSource` is a dep
    // for the same reason `proxy` is — it is half of the document the frame gets — and it is
    // memoized on `imageProxy`, so it moves only when the proxy itself does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, proxy, imgSource, mounted, cidImages, loadTrackingPixels, hasText, engine, messageId, subject, envelope, askInPage, mediaWidth, reader, fitDesign, settledCids]);

  /**
   * FLIP THE DARK TRANSFORM ON THE LIVE DOCUMENT — never by rebuilding the srcdoc. The transform is gated on
   * `:root[data-ohmail-dark]` in the frame's own sheet, with direct colour changes for an oversized WebKitGTK
   * layer. Both paths keep the same document and reading position. The effect
   * itself sits below `frameKey`: it writes only once the frame's own document has loaded.
   */

  /**
   * Size the frame to the mail — and the obvious way to do it runs away. A fixed-height frame with its own scrollbar
   * is the thing every reader hates about webmail; a mail client's message is as tall as the message and the PANE
   * scrolls. Reading `contentDocument` is what `allow-same-origin` is for, and safe for the header's reason — no
   * script inside to abuse it. The runaway, measured in a real browser: this was
   * `Math.max(documentElement.scrollHeight, body.scrollHeight)`, re-run from a `ResizeObserver` observing the IFRAME.
   * `documentElement.scrollHeight` is `max(content, VIEWPORT)`, and inside a frame the viewport IS the height just
   * set — every measurement returned at least the previous answer, the observer fired on our own write, and a 159 px
   * message occupied 1 617 px and climbing.
   */

  /**
   * No unit test could see this: jsdom performs no layout, so every number is 0 there; it took driving Chrome at the
   * acceptance fixture.
   */

  /**
   * `height:auto!important` did not close it, measured again: the rule says nothing about a
   * CHILD. `<div style="height:150vh">` measured `frame.style.height` = 33 554 400 px —
   * Chrome's layout ceiling — because inside the frame the viewport is the height written a
   * moment earlier, so 150vh grows with every pass; and
   * `<style>html,body{height:300vh!important}</style>` reached the same number by beating the
   * rule head-on (equal specificity, later in the document). A message is not allowed to do
   * that to the tab it is opened in.
   */

  /**
   * So the measurement stops reading a viewport the sender can move: (1) the frame is set to
   * {@link PROBE_PX} — a CONSTANT — and read under it, so every viewport unit resolves against a
   * number the sender cannot influence and no feedback edge remains; (2)
   * `documentElement.offsetHeight` — the html box, content-sized, never clamped up to the
   * viewport the way `scrollHeight` is; (3) {@link MAX_FRAME_PX}, also sender-proof — a mail
   * wanting more gets the frame's own scrollbar, a bad reading experience and not a hung tab;
   * (4) the observer watches the mail's `body` and this component's own container — NEVER the
   * iframe, because the iframe's size is what this function WRITES.
   */

  /**
   * The probe and the final write are one straight line, and nothing may sit between:
   * `ResizeObserver` reports against the box it last reported, and both writes happen inside
   * one task, so the probe is never observed and (4) stays safe. An early `return` in between
   * would leave the frame AT the probe height and start a permanent oscillation — the only
   * branch here is on the write itself. The 1 px epsilon and the remembered height are GONE
   * with the feedback edge that needed them. A call whose inputs have not moved since the last
   * one returns BEFORE the probe ({@link measureInputs}), so it reads and writes nothing.
   */
  /**
   * Stable, so React detaches and attaches the ref only when the ELEMENT changes — which is
   * exactly once per document now, and is where the remembered height goes back on.
   */
  const disarm = useRef<(() => void) | null>(null);
  const attachFrame = useCallback((el: HTMLIFrameElement | null) => {
    if (!el) {
      disarm.current?.();
      disarm.current = null;
      // The queue cancels pending loads. Release finished pictures before the frame loses its document.
      for (const image of frameRef.current?.contentDocument?.images ?? []) image.removeAttribute("src");
      setFailedPictures(null);
    }
    frameRef.current = el;
    /* A first element has no height of its own to carry; the height this document was last fitted
       to (`mail-doc-cache.ts`) stands in until its load measures it, so a card shown again opens at
       its size instead of growing from the stylesheet's floor. */
    const seed = heightRef.current || seedHeight.current;
    if (el && seed) el.style.height = seed;
  }, []);
  /** Where the fitted height is kept, and for which document — read by the stable callbacks here. */
  const seedHeight = useRef<string>("");
  const fitStore = useRef<{ key: string; cache: MailDocCache<unknown> } | null>(null);
  /**
   * THE SIZES THE LAST MEASUREMENT LEFT, in the observer's terms (border box, rounded) — so the
   * observer below can tell a change from its own first report, or from a pile shown again, without
   * a layout read.
   */
  const sizes = useRef(new WeakMap<Element, string>());
  const dragFrame = useRef<{ frame: HTMLIFrameElement; width: number } | null>(null);
  const reportLayout = useRef(onBodyLayout);
  reportLayout.current = onBodyLayout;

  const probe = useCallback(() => {
    const frame = frameRef.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc?.documentElement || dragFrame.current) return;
    // Keep the carried height until the empty document gives way to the mail and its header.
    if (frame.style.height && !doc.head?.firstElementChild) return;
    const root = doc.documentElement;
    const reader = root.hasAttribute("data-ohmail-reader");
    const frameStyle = reader || frame.closest(".oh-message[data-unread]") ? getComputedStyle(frame) : null;
    const inset = frameStyle === null ? "" : frameStyle.getPropertyValue("--ohmail-paper-pad") ||
      (reader ? frameStyle.getPropertyValue("--sheet-pad") : "");
    if (inset !== root.style.getPropertyValue("--ohmail-paper-inset")) {
      root.style.setProperty("--ohmail-paper-inset", inset);
    }
    // The frame and its mail are as the last run left them, so the probe would write what is
    // already there, and the probe itself clamps the pane's scroll for a task. Checked before the
    // scrollers are read and before any attribute comes off, so no half-probe is left behind.
    if (sameMeasureInputs(lastMeasure.current, measureInputs(frame, doc))) return;
    // ── PRESERVE THE PANE'S SCROLL ACROSS THE PROBE ────────────────────────────────────
    // Capture the scroll offset of every scrollable ancestor BEFORE the probe shrinks the
    // frame, and restore each AFTER the final height is written. Without this, the probe's
    // forced layout clamps a scrolled-down pane's scrollTop to the shrunken maximum and the
    // restore never puts it back — see {@link scrollAncestors}. Reading `.scrollTop` in the
    // restore flushes layout at the FINAL height first, so the assignment lands against the
    // full scroll range, not the probe's. Both writes stay in one task so nothing paints in
    // between and the reader sees no motion.
    const scrollers = scrollAncestors(frame);
    const tops = scrollers.map((el) => el.scrollTop);

    const restore = frame.style.height;

    // Read the unscaled letter at a fixed height so the previous fit cannot change the next one.
    root.removeAttribute("data-ohmail-scaled");
    /* Off for the probe alongside the scale, and for the same reason: the reading must be a pure
       function of the content, and a root that is not a scroll container is a root laid out
       under different rules than the one the previous pass measured. */
    root.removeAttribute("data-ohmail-fitclip");
    /* The room it gives up is held beside it: the column above keeps its length, so no scroll is cut and put back.
       WebKit scrolls in steps, and a write in the middle of them ends the person's scroll. */
    const givenUp = frame.offsetHeight - PROBE_PX;
    if (givenUp > 0) frame.style.marginBottom = `${givenUp}px`;
    frame.style.height = `${PROBE_PX}px`;

    const column = frame.clientWidth;
    const simple = root.getAttribute("data-ohmail-reflow") === "1";
    const fitCanvas = fitDesign && !simple;
    if (!simple) {
      // The generic sheet reflows at phone widths. The app reader and News body keep the sender's canvas.
      if (!fitCanvas && column > 0 && column < REFLOW_BELOW_PX) root.setAttribute("data-ohmail-reflow", "column");
      else root.removeAttribute("data-ohmail-reflow");
    }
    root.removeAttribute("data-ohmail-breaks");
    unfit(doc);
    const narrow = fitDesign && column > 0 && column < REFLOW_BELOW_PX;
    // One long word must not decide the size of the whole letter: it breaks before anything is fitted.
    if ((fitCanvas || narrow) && column > 0 && root.scrollWidth > column) {
      markLongWords(doc);
      root.setAttribute("data-ohmail-breaks", "");
    }
    if (fitCanvas) fitTableColumns(doc);
    const narrowed = narrow && root.scrollWidth > column ? fitNarrow(doc, column) : null;
    if (fitCanvas && !narrow && root.scrollWidth > Math.max(column, FIT_MAX_PX)) root.setAttribute("data-ohmail-reflow", "wide");
    const natural = root.scrollWidth;
    const reflow = root.getAttribute("data-ohmail-reflow");
    // WebKit can leave a fixed table wider than its column even in the generic sheet's reflow.
    const scale = narrowed ?? fitScale(column, natural, simple || reflow === "wide", fitCanvas || reflow === "column");
    const sideways = column > 0 && Math.ceil(natural * scale) > column;
    // Measured BEFORE the transform is applied, then scaled by the same factor — a transform is
    // a paint-time operation and never changes `offsetHeight`, so the frame would otherwise be
    // told to reserve the mail's full unscaled height and leave a gap under a fitted message.
    // Keep fractional line heights until the final rounding, especially on short scaled tables.
    const raw = Math.ceil((cssRect(root).height || root.offsetHeight) * scale);
    const h = Math.min(raw, MAX_FRAME_PX);
    /** The mail wanted more room than {@link MAX_FRAME_PX} allows, so the frame really is short. */
    const clampedByCeiling = raw > MAX_FRAME_PX;

    if (scale < 1) {
      root.style.setProperty("--ohmail-scale", String(scale));
      root.setAttribute("data-ohmail-scaled", "1");
    } else {
      root.style.removeProperty("--ohmail-scale");
    }
    // A transform leaves unscaled layout overflow behind. The pane handles vertical scrolling
    // unless the frame hit its height ceiling. A genuinely wider letter keeps horizontal scrolling.
    let bar = 0;
    if (!clampedByCeiling && h > 0) {
      if (sideways) {
        root.setAttribute("data-ohmail-fitclip", "sideways");
        // Reserve the scrollbar's strip on platforms that draw classic scrollbars.
        bar = Math.max(0, (doc.defaultView?.innerHeight ?? 0) - root.clientHeight);
      } else if (scale < 1) {
        root.setAttribute("data-ohmail-fitclip", "");
      }
    }
    // The next frame element carries this height while its document loads.
    frame.style.height = heightRef.current = h > 0 ? `${Math.min(h + bar, MAX_FRAME_PX)}px` : restore;
    frame.style.removeProperty("margin-bottom");

    if (!clampedByCeiling && h > 0) {
      settleFrame(frame, doc);
      heightRef.current = frame.style.height;
    }

    for (let i = 0; i < scrollers.length; i++) {
      if (scrollers[i]!.scrollTop !== tops[i]) scrollProgrammatically(scrollers[i]!, tops[i]!);
    }
    fitDarkPaint(doc, scrollAncestors);
    lastMeasure.current = measureInputs(frame, doc);
    /* Layout is clean after the read above, so these cost nothing more. */
    const shell = shellRef.current;
    sizes.current.set(root, sizeKey(root.offsetWidth, root.offsetHeight));
    if (doc.body) sizes.current.set(doc.body, sizeKey(doc.body.offsetWidth, doc.body.offsetHeight));
    if (shell) sizes.current.set(shell, sizeKey(shell.offsetWidth, shell.offsetHeight));
    const store = fitStore.current;
    if (store && frame.style.height) store.cache.setFit(store.key, { width: frame.clientWidth, height: frame.style.height });
    reportLayout.current?.();
  }, [fitDesign]);
  const measure = useCallback(() => {
    try {
      probe();
    } finally {
      // A probe that broke off holds no room: the frame's own change of height then asks for the next measure.
      frameRef.current?.style.removeProperty("margin-bottom");
    }
  }, [probe]);

  // Keyed on the DOCUMENT, not the `mail` object: a re-sanitize that yields the same bytes (a new
  // map of the same pictures, a host's new closure) is the same frame and must not probe it again.
  /**
   * IS THERE A FRAME ON SCREEN, OR IS THIS THE APP'S OWN TYPE?: Computed HERE, above the three early returns below,
   * because it is read by a hook and a hook may not sit behind a return. That placement is also what makes it total:
   * `!mail` (no html, or nothing left after sanitizing), `unsupported` and `oversize` all render {@link BodyText} and
   * therefore all draw NO IMAGES — the same fact the `ok` branch's `proseView` states, reached by a different road.
   * Answering only for the `ok` branch would have left three renderings this component treats identically reported as
   * though they carried a frame. The `ok` branch's own `proseView` is this value; see its note below for the three
   * terms.
   */
  const framelessView =
    mail?.state !== "ok" ? true : mail.prose && hasText && (!showOriginal || !mail.frameFits);
  useLayoutEffect(() => {
    if (framelessView) {
      reportLayout.current?.();
      restoreFormat();
    }
  }, [framelessView, mail, restoreFormat]);
  /**
   * THE QUOTED HISTORY, FOLDED — per message, collapsed on every mount. On a frame the fold applies
   * only to a body framed by its own classification: "Show original" on a prose letter shows the
   * sender's document whole, with no toggle. While folded, the frame draws the cut document and
   * everything that reads the document (its links, the pictures to fetch, the notice) reads the
   * cut one; opened, the whole one.
   */
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const foldId = messageId ?? html ?? "";
  const historyOpen = historyFor === foldId;
  const sheetId = useId();
  const frameFold = mail?.state === "ok" && !framelessView && !(mail.prose && hasText) && mail.fold !== null ? mail.fold : null;
  const toggleFrameHistory = useCallback((event?: { currentTarget: EventTarget | null }) => {
    if (frameFold?.envelope && onOpenEnvelope) onOpenEnvelope(event);
    else setHistoryFor(historyOpen ? null : foldId);
  }, [frameFold, onOpenEnvelope, historyOpen, foldId]);
  const frameFolded = frameFold !== null && !historyOpen;
  /**
   * THE THREE-TERM ANSWER, IN ONE PLACE SO NOTHING DISAGREES WITH ANYTHING ELSE.
   *
   * `adaptable` — this mail is light, so inverting it means something. False for a mail drawn
   * dark by its sender, and false before there is a document to have read.
   * `dark` — the filter is actually on. The live `toggleAttribute` and the surround both read
   * THIS, so a mail the transform declines to touch never gets a dark-styled frame around a
   * light body.
   */
  // The document on screen decides: a folded reply is read without the history it does not draw.
  const adaptable = mail?.state === "ok" ? (frameFolded ? mail.foldLight : mail.light) : false;
  const dark = darkWanted && adaptable;
  bands.current = mail?.state === "ok" ? { breaks: mail.breaks, at: mail.frameWidth } : null;
  // The shell is drawn only with a document (the first client render is the server's text).
  const shellShown = mail?.state === "ok";
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const take = (): void => {
      if (dragFrame.current) return;
      const w = shell.clientWidth;
      if (!(w > 0)) return;
      lastLetterWidth = w;
      const guard = widthGuard.current;
      const first = guard.width === null;
      const step = first ? Number.POSITIVE_INFINITY : Math.abs(w - guard.width!);
      guard.width = w;
      const b = bands.current;
      if (b === null) return;
      const now = letterBand(w, b.breaks), was = letterBand(b.at, b.breaks);
      if (now === was) {
        guard.left = null;
        return;
      }
      // The pane's scrollbar answering the last crossing: it would only flip the letter back.
      if (step <= SCROLLBAR_STEP_PX && guard.left === now) return;
      guard.left = first ? null : was;
      setMediaWidth(w);
    };
    take();
    if (typeof ResizeObserver === "undefined") return;
    const columns = shell.closest(".fr-columns");
    const release = () => {
      const held = dragFrame.current;
      if (!held) return;
      dragFrame.current = null;
      held.frame.style.removeProperty("width");
      held.frame.style.removeProperty("max-width");
      held.frame.style.removeProperty("transform");
      held.frame.style.removeProperty("transform-origin");
    };
    const drag = (event: Event) => {
      if (!(event as CustomEvent<boolean>).detail) {
        release();
        take();
        measure();
        return;
      }
      const frame = frameRef.current;
      const width = lastMeasure.current?.column;
      if (!frame || !width || lastMeasure.current?.frame !== frame) return;
      dragFrame.current = { frame, width };
      frame.style.width = `${width}px`;
      frame.style.maxWidth = "none";
      frame.style.transformOrigin = "top left";
    };
    const ro = new ResizeObserver(() => {
      const held = dragFrame.current;
      if (!held) {
        take();
        return;
      }
      // Keep the mail's layout and the scroller's height until the divider is released.
      const room = held.frame.parentElement?.clientWidth ?? held.width;
      const scale = Math.min(1, room / held.width);
      const inset = Math.max(0, (room - held.width) / 2);
      held.frame.style.transform = `translateX(${inset}px) scale(${scale})`;
    });
    ro.observe(shell);
    columns?.addEventListener("oh-column-drag", drag);
    return () => {
      columns?.removeEventListener("oh-column-drag", drag);
      ro.disconnect();
      release();
    };
  }, [shellShown, measure]);
  const shownDoc = mail?.state === "ok" ? (frameFolded ? mail.foldDoc! : mail.doc) : null;
  const shownKey = mail?.state === "ok" ? (frameFolded ? mail.foldKey : mail.frameKey) : null;
  /** What the frame on screen was built from: the cut document's lists while folded. */
  const shown = mail?.state === "ok" ? (frameFolded ? frameFold : mail) : null;
  const frameKey = shownKey;
  // The pipe delivers bytes after load, sometimes before. Keep them out of the cached
  // document and update every occurrence in the current frame, including repeated logos.
  const pictures = remoteLoaded ? resolvedRemoteImages : undefined;
  useLayoutEffect(() => {
    if (mail?.state !== "ok" || frameKey === null || loadedKey !== frameKey) return;
    const doc = frameRef.current?.contentDocument;
    if (doc) showPictures(doc, mail.blocked, pictures);
  }, [mail, pictures, frameKey, loadedKey]);
  useLayoutEffect(() => {
    if (original || showOriginal || mail?.state !== "ok") return;
    const root = framelessView ? shellRef.current : loadedKey === frameKey ? frameRef.current?.contentDocument?.documentElement : null;
    if (!root) return;
    return displayPictures(root, (src) => {
      if (!messageId || !ownImages.has(src)) return;
      const list = engine?.attachmentsOf(messageId, { includeInlineParts: true });
      return list?.state === "ready" ? list.items.find((item) => item.objectUrl === src)?.blob : undefined;
    });
  }, [original, showOriginal, mail, framelessView, loadedKey, frameKey, engine, messageId, ownImages]);
  useLayoutEffect(() => {
    // The height is already written when this commit adds the frame's end marker.
    if (!framelessView && frameKey !== null && loadedKey === frameKey) {
      reportLayout.current?.();
      restoreFormat();
    }
  }, [framelessView, frameKey, loadedKey, restoreFormat]);
  const docCache = engine && messageId ? mailDocCacheFor<unknown>(engine) : null;
  fitStore.current = frameKey !== null && docCache ? { key: frameKey, cache: docCache } : null;
  seedHeight.current = frameKey !== null && docCache ? docCache.fitOf(frameKey)?.height ?? "" : "";
  /* The dark flip (see `dark` above), once this frame's own document has loaded: before that the
     element holds the browser's empty first document, and touching it costs a read per new frame
     for a document about to be replaced, which carries the value it was built with anyway. */
  useLayoutEffect(() => {
    if (frameKey === null || loadedKey !== frameKey) return;
    const doc = frameRef.current?.contentDocument;
    if (!doc) return;
    const look = (on: boolean) => {
      doc.documentElement.toggleAttribute("data-ohmail-dark", on);
      fitDarkPaint(doc, scrollAncestors);
    };
    look(dark);
    if (!dark) return;
    // Paper is white: the letter prints as it was sent, and takes the dark look again after it.
    const print = (e: Event) => look(e.type === "afterprint");
    window.addEventListener("beforeprint", print);
    window.addEventListener("afterprint", print);
    const stop = () => {
      window.removeEventListener("beforeprint", print);
      window.removeEventListener("afterprint", print);
      releaseDarkPaint(doc);
    };
    if (!window.matchMedia || !document.documentElement.hasAttribute("data-webkit-gtk")) return stop;
    // Moving between monitors may change the buffer scale without resizing the column.
    let scale: MediaQueryList;
    const watch = () => {
      scale = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      scale.addEventListener("change", changed, { once: true });
    };
    const changed = () => { fitDarkPaint(doc, scrollAncestors); watch(); };
    watch();
    return () => {
      scale.removeEventListener("change", changed);
      stop();
    };
  }, [dark, loadedKey, frameKey]);
  useEffect(() => {
    // THE FRAME ON SCREEN MUST BE THE ONE THIS MAIL LOADED. A fresh element's document is the
    // browser's empty one until `load` fires, and measuring or observing that measures nothing
    // and observes a body that is about to be replaced.
    if (frameKey === null || loadedKey !== frameKey) return;
    const frame = frameRef.current;
    const shell = shellRef.current;
    const doc = frame?.contentDocument;
    if (!doc) return;
    const fontLoaded = () => {
      // The final scaled scroll width can mask a font's change to the natural width.
      lastMeasure.current = null;
      measure();
    };
    let active = true;
    doc.fonts?.addEventListener("loadingdone", fontLoaded);
    // Sandboxed documents can load fonts without dispatching their events to the parent.
    if (doc.fonts?.status === "loading") void doc.fonts.ready.then(() => { if (active) fontLoaded(); });
    const stopFonts = () => {
      active = false;
      doc.fonts?.removeEventListener("loadingdone", fontLoaded);
    };
    if (typeof ResizeObserver === "undefined") return stopFonts;
    /**
     * MEASURED ONCE PER LOAD (`onLoad` below), and again only for a real change: the mail's body
     * grew (a picture arrived) or the column moved. The observer's first report, and every report
     * after a pile is shown again, carries the sizes the last measurement left (`sizes`), and is
     * answered with nothing — it used to probe every frame again, a forced layout per frame per
     * switch.
     */
    const contentWidths = new Map<Element, number>();
    const ro = new ResizeObserver((entries) => {
      let changed = false;
      for (const en of entries) {
        const b = en.borderBoxSize?.[0];
        const width = contentWidths.get(en.target);
        if (en.target.localName === "img") {
          checkOverflow();
          if (width === undefined) continue;
        }
        if (width !== undefined) {
          const next = Math.round(b?.inlineSize ?? (en.target as HTMLElement).offsetWidth);
          if (next !== width) {
            contentWidths.set(en.target, next);
            lastMeasure.current = null;
            changed = true;
          }
          continue;
        }
        const k = b ? sizeKey(b.inlineSize, b.blockSize) : "";
        if (k === "" || sizes.current.get(en.target) !== k) {
          if (k !== "") sizes.current.set(en.target, k);
          changed = true;
        }
      }
      if (changed && !pending) measure();
    });
    // The mail's own content, and the column it sits in. Deliberately NOT `frame`.
    ro.observe(doc.documentElement, { box: "border-box" });
    if (doc.body) {
      ro.observe(doc.body, { box: "border-box" });
      // A table can grow wider inside fixed body and root boxes.
      for (const child of doc.body.children) {
        contentWidths.set(child, (child as HTMLElement).offsetWidth);
        ro.observe(child, { box: "border-box" });
      }
    }
    if (shell) ro.observe(shell, { box: "border-box" });
    // Content can grow inside a fixed box without resizing any observed ancestor.
    let pending = 0;
    const checkOverflow = () => {
      if (pending) return;
      pending = requestAnimationFrame(() => {
        pending = 0;
        // A hidden preview can keep the scroll height unchanged.
        lastMeasure.current = null;
        measure();
      });
    };
    // WebKit suppresses events in script-free frames. Watch disclosures and pictures from outside.
    for (const image of doc.images) ro.observe(image, { box: "border-box" });
    const changes = new MutationObserver((records) => {
      for (const record of records) {
        if (record.attributeName === "open") checkOverflow();
        for (const node of record.addedNodes) {
          if (node.nodeName === "IMG") ro.observe(node as Element, { box: "border-box" });
        }
      }
    });
    if (doc.body) changes.observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
    doc.addEventListener("load", checkOverflow, { capture: true, passive: true });
    doc.addEventListener("toggle", checkOverflow, { capture: true, passive: true });
    return () => {
      changes.disconnect();
      doc.removeEventListener("load", checkOverflow, true);
      doc.removeEventListener("toggle", checkOverflow, true);
      if (pending) cancelAnimationFrame(pending);
      stopFonts();
      ro.disconnect();
    };
  }, [loadedKey, measure, frameKey]);

  /**
   * REPORT IT — see {@link MessageBodyProps.onRenderMode}. In an effect, so nothing is announced for a render React
   * may discard, and so a listener that sets state is never doing it during this component's render. The reported
   * value is derived from a BOOLEAN, so a listener that maps it to a primitive gets React's own bail-out on an
   * unchanged value and this cannot become a loop however unstable the callback's identity is. It follows the
   * reader's "Show original" press, which is the point: that press brings the frame back and with it every picture
   * the html paints, and a signal that ignored it would leave a strip listing pictures that are already on screen.
   */
  useEffect(() => {
    onRenderMode?.(framelessView ? "prose" : "framed");
  }, [framelessView, onRenderMode]);

  /**
   * THE FRAME'S LINKS, ON THE SHELL'S LIST WHILE THE FRAME IS ON SCREEN (`rendered-links.ts`): the
   * desktop shell opens a frame's link only when it is reported. The frameless path draws its own
   * anchors through `BodyText`, which reports those, so a message is one surface either way. The
   * marked ones ride along: the shell asks before it opens one.
   */
  const framedLinks = shown !== null && !framelessView ? shown : null;
  useRenderedLinks(framedLinks?.links ?? NO_LINKS, framedLinks?.asks ?? NO_LINKS);

  /**
   * THE ASK PAGES THE LOADED FRAME'S MARKED LINKS POINT AT (`link-ask.ts`), taken back when the
   * next document loads and on unmount.
   */
  useEffect(() => () => {
    disarm.current?.();
    disarm.current = null;
  }, []);

  /** A press in the frame hands the app's keys back once it is over (`letter-focus.ts`). */
  useEffect(() => holdLetterFocusWatch(window), []);

  /**
   * ── ASK FOR THE EMBEDDED IMAGES THIS RENDERING IS SHOWING BLANKED — see {@link MessageBodyProps.onCidImages}
   * ──────────────────────────────────────────────────────────── Every rendering that can SHOW them: the frame, and
   * the frameless path when the walker produced structure (its image runs draw the resolved bytes in place — the
   * signature-logo case, which classifies prose). Only the text-part fallback (`rich === null`) asks for
   * nothing — it draws no images, so fetching bytes it cannot show would be pure spend; the strip lists the parts
   * there. A resolved reference drops out of the list. In the reader, a completed request also clears the
   * waiting space for any part that did not arrive. The engine owns retries and can still deliver it later.
   */
  const wantedCids =
    mail?.state === "ok" && shown !== null && (!framelessView || mail.rich !== null) ? shown.cids : undefined;
  useEffect(() => {
    if (!wantedCids?.length || !onCidImages) return;
    if (settledCids && wantedCids.every((cid) => settledCids.has(cid))) return;
    const request = onCidImages(wantedCids);
    if (!settledCids) return;

    let current = true;
    const finish = (): void => {
      if (current) setFinishedParts({ messageId, html, ids: new Set([...settledCids, ...wantedCids]) });
    };
    void Promise.resolve(request).then(finish, finish);
    return () => { current = false; };
  }, [wantedCids, onCidImages, settledCids, messageId, html]);

  /**
   * ── AND THE SAME FOR REMOTE PICTURES, ON A DOOR THAT FETCHES THEM ITSELF ────────────────
   *
   * Gated on `remoteLoaded`: asking for bytes the reader has not consented to would be the button
   * pressing itself. `pixel` entries are filtered here, see {@link MessageBodyProps.onRemoteImages};
   * `via === "img"` because a CSS `url()` cannot take a `data:` URI. A held picture is left out
   * (`blocked` still lists it for the privacy count), so the list drains. The JOIN is the effect's
   * dependency because the array is a fresh identity every render.
   */
  const wantedRemote = shown !== null && !framelessView && remoteLoaded
    ? [...new Set(shown.blocked
      .filter((b) => b.via === "img" && !b.pixel && !resolvedRemoteImages?.has(b.url))
      .map((b) => b.url))]
    : undefined;
  const wantedRemoteKey = wantedRemote?.join("\u0000");
  useEffect(() => {
    if (wantedRemoteKey) onRemoteImages?.(wantedRemoteKey.split("\u0000"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key IS the array's identity
  }, [wantedRemoteKey, onRemoteImages]);

  /**
   * ── WHAT WAS REFUSED, AND WHAT IS SAID ABOUT IT ─────────────────────────────────────────
   *
   * Computed HERE, above the early returns, because the effect that reports it to a host is a hook
   * — the same reason `framelessView` sits up here. On the three renders that carry no sanitized
   * document (`!mail`, `unsupported`, `oversize`) the terms are empty and nothing is refused, which
   * is also what those renders have always said: no bar.
   */
  const okMail = mail && mail.state === "ok" ? mail : null;
  const named = okMail && shown ? shown.blocked : NO_ASSETS;
  // A door that fetches pictures itself (`onRemoteImages`; `tauri://localhost`, where `proxy` is null) shows only
  // what arrived: a CSS `url()` or a picture past its part cap stays blank, so it stays blocked.
  const remote = proxy === null && remoteLoaded && imageProxy != null && onRemoteImages != null
    ? named.filter((b) => b.pixel || !(b.via === "img" && resolvedRemoteImages?.has(b.url)))
    : named;
  const sheets = okMail ? okMail.sheets : NO_SHEETS;
  const pixels = remote.filter((b) => b.pixel).length;
  /**
   * Did the pictures actually load? Not the same question as `remoteLoaded`. `remoteLoaded` is the READER's answer —
   * the stored flag, this session's press, the account's auto mode; whether anything then loaded is a second fact,
   * and the bar is about that one: keying it on consent means a message can show blanked boxes while the bar says
   * nothing. The two disagree exactly where the sanitizer was also given no proxy — a client with no image proxy (the
   * demo, any build with no API) and the fail-closed branch where {@link proxyImgSource} cannot state a source the
   * frame's policy would accept; in both, the pictures are counted in `mail.blocked` and must be reported as blocked.
   */

  /**
   * Reading `proxy` rather than re-deriving is what makes that impossible to get wrong — it is the value the rewrite
   * was performed with. The measured case behind the second half: an app served from an IPv6 literal origin —
   * `img-src http://[::1]:45365/api/img` refused BOTH a matching and a non-matching url in Chromium while `'self'`
   * fetched both, and CSP3's `host-char` (ALPHA/DIGIT/"-") offers no spelling that works, so `null` is the only
   * truthful answer. Production is a domain; this is a development topology.
   */
  const remoteShown = proxy !== null;
  // UNDER THE LOADED MODES THE BEACONS ALONE WERE REFUSED — and that refusal is still said, in a
  // sentence of its own, because it is the one privacy fact this product is named for and the
  // "images by default" world would otherwise report nothing at all. Unless the reader turned the
  // pixel switch off too (`loadTrackingPixels`), in which case nothing was refused and nothing is
  // said. The manual-mode sentences below are untouched by this term.
  const pixelsRefused = remoteShown && !loadTrackingPixels ? pixels : 0;
  // A loaded remote image is no longer "blocked", so it contributes nothing to the bar — the
  // status line that used to say "Images loaded for this message." was pure noise and is gone.
  // Blocked stylesheets have no consent path, so they still count even when images loaded.
  const hasBlocked = (remote.length > 0 && !remoteShown) || sheets.length > 0 || pixelsRefused > 0;
  /**
   * The sentences, chosen once (`sayBlocked`) for the bar below AND for the host's glyph. The
   * caption follows the beacon when there is one — the fact this product is named for leads —
   * then the pictures, then the stylesheet; the glyph's text is the bar's sentences joined by a
   * space, in the bar's order.
   */
  const said = hasBlocked ? sayBlocked({ remoteCount: remote.length, sheetCount: sheets.length, pixels, remoteShown, pixelsRefused }) : null;
  const notice = said === null ? null : noticeOf(said);
  const noticeKind = notice?.kind ?? null;
  const noticeCaption = notice?.caption ?? null;
  const noticeText = notice?.text ?? null;
  /**
   * REPORT IT — see {@link MessageBodyProps.onNotice}. In an effect, for the reasons `onRenderMode`
   * gives, and keyed on the three STRINGS rather than on an object, so a host storing the answer is
   * told once per real change and never once per render.
   */
  useEffect(() => {
    if (!onNotice) return;
    onNotice(
      noticeKind !== null && noticeCaption !== null && noticeText !== null
        ? { kind: noticeKind, caption: noticeCaption, text: noticeText }
        : null,
    );
  }, [onNotice, noticeKind, noticeCaption, noticeText]);

  /**
   * IS THIS MAIL ELIGIBLE for the frameless rendering — the document's answer plus the text part
   * this component holds. It drives the flip control after the body (the way between the app's
   * own type and the sender's own layout), which may only appear where there is one to go back
   * TO. It is deliberately NOT a term of {@link showBar}: a prose letter with nothing blocked has
   * no sentence to show, and a bar put up to carry only the flip is the empty strip this removes.
   */
  const proseable = mail?.state === "ok" && mail.prose && hasText && mail.frameFits;
  /* The same three terms as {@link framelessView} above, and deliberately that value rather than a
     second spelling of it: two copies of this expression would be two things to keep in step, and
     the one the strip reads is the one computed above. */
  const proseView = framelessView;
  const canAdapt = themeDark && adaptable && !proseView;
  // The frame proxy handles images and CSS, including pixels when the account allows them.
  // A transport supplying image bytes can fill ordinary image elements only.
  const canLoad = imageProxy != null && onLoadRemote != null && !remoteLoaded && !proseView &&
    named.some((asset) => {
      if (canDraw) {
        return (asset.via === "img" || asset.via === "css") &&
          (!asset.pixel || loadTrackingPixels) && imageProxy(asset.url) !== "";
      }
      return asset.via === "img" && !asset.pixel && onRemoteImages != null && imageProxy(asset.url) !== "";
    });
  const [failedPictures, setFailedPictures] = useState<Document | null>(null);
  const canRetryPictures = !proseView && proxy !== null && failedPictures !== null &&
    frameRef.current?.contentDocument === failedPictures;
  const retryPictures = useCallback(() => {
    const doc = frameRef.current?.contentDocument;
    if (doc && proxy !== null) proxiedImages.retry(doc);
  }, [proxy]);
  /**
   * HANDED OUT — see {@link MessageBodyProps.onControls}. The same four terms the drawn controls read below, listed
   * once per real change: the list is rebuilt when a term, a state or the language changes, never once per render.
   */
  const hostTakesControls = onControls != null;
  const controlWords = bodyFormatLocale();
  // A press reaches the latest handler, so a host that hands a new one each render does not rebuild the list.
  const pressed = useRef({ load: onLoadRemote, setOriginal });
  pressed.current = { load: onLoadRemote, setOriginal };
  const controls = useMemo((): readonly BodyControl[] => {
    if (!hostTakesControls) return [];
    const out: BodyControl[] = [];
    if (canLoad) out.push({ id: "pictures", label: COPY.show, onPress: () => pressed.current.load?.() });
    else if (canRetryPictures) out.push({ id: "pictures", label: COPY.retryImages, onPress: retryPictures });
    if (canAdapt) {
      out.push({
        id: "adapt",
        label: original ? COPY.darkAdapt : COPY.darkOriginal,
        title: original ? COPY.darkAdaptTitle : COPY.darkOriginalTitle,
        pressed: original,
        onPress: () => pressed.current.setOriginal(!original),
      });
    }
    if (frameFold !== null) {
      out.push({
        id: "history",
        label: historyOpen ? BODY_TEXT_COPY.hide : BODY_TEXT_COPY.show,
        expanded: historyOpen,
        controls: sheetId,
        at: frameFold.at,
        onPress: toggleFrameHistory,
      });
    }
    if (proseable) {
      out.push({
        id: "design",
        label: showOriginal ? COPY.plain : COPY.design,
        title: showOriginal ? COPY.plainTitle : COPY.designTitle,
        pressed: showOriginal,
        onPress: toggleFormat,
      });
    }
    return out;
    // `controlWords` is the language the labels are read in: a switch rebuilds them.
  }, [hostTakesControls, canLoad, canRetryPictures, retryPictures, canAdapt, original, frameFold, historyOpen, sheetId, toggleFrameHistory, proseable, showOriginal, toggleFormat, controlWords]);
  useEffect(() => {
    onControls?.(controls);
  }, [onControls, controls]);

  // ── no html, or nothing left after sanitizing: the text part, unchanged ──
  if (!mail) return <BodyText text={text} subject={subject} envelope={envelope} onOpenEnvelope={onOpenEnvelope} {...asking} />;

  // ── a DOM the sanitizer could not use (a server render), or an html part past the size
  //    cap. Both render the text WITH THE REASON — never the raw html, never a blank frame. ──
  if (mail.state !== "ok") {
    return (
      <>
        {/* Before the mount the sanitizer is not asked yet: this text is a stand-in for the
            frame about to replace it, and its top is no top (the read rule waits, `reader-seen.ts`). */}
        {mounted ? null : <span data-body-pending="" hidden />}
        <p className="mb-note">
          {mail.state === "oversize" ? COPY.oversize : COPY.unsupported}
        </p>
        <BodyText text={text} htmlFold={mail.historyAt} subject={subject} envelope={envelope} onOpenEnvelope={onOpenEnvelope} {...asking} />
      </>
    );
  }

  // `remote`, `sheets`, `pixels`, `remoteShown`, `pixelsRefused`,
  // `hasBlocked` and `said` are computed above the early returns, beside
  // `framelessView`, because a hook reads them. The bar also carries the
  // dark-viewer toggle, so it appears in a dark theme even with nothing
  // blocked; the empty text span still takes the flex space, pushing the
  // toggle right. `adaptable`, not `themeDark` alone: a mail the sender
  // already drew dark has no adaptation to offer, and a control that
  // visibly does nothing is worse than an absent one.
  /**
   * The frameless path — a letter, set in the app's own type. `mail.prose` is the document's
   * answer; this component adds two terms: an empty text part keeps its frame, and "Show original"
   * is a press and only a press (the `remoteLoaded` inference framed every pictured message under
   * the load-by-default setting). What renders: the walker's node tree, else the text part, both
   * through {@link BodyText} — no markup string ever enters the app's document
   * (`test/message-body-prose.test.ts` plants hostile markup and asserts none reaches the DOM). The
   * bar stays when it has something to say, never for the flip alone; dark toggle suppressed.
   */
  /**
   * THE HOST SAYS IT, OR THE BAR DOES — never both, never neither. `onNotice` present means the
   * mounting surface states the blocking disclosure in its own chrome (a meta line: the stream
   * card's head, the message header, the Screener card's line), so the sentence and its glyph
   * leave this bar; what stays is a control with a job.
   */
  const hostTakesNotice = onNotice != null;
  const barSaysIt = hasBlocked && !hostTakesNotice;
  /**
   * THE BAR CARRIES A SENTENCE OR A CONTROL WITH A JOB — never nothing. `barSaysIt` is the
   * privacy disclosure (a beacon or a stylesheet the message named and this refused), where this
   * component is the one saying it; `canAdapt` is the dark-viewer toggle, meaningful only over a
   * frame in a dark theme; `controlsOnly` is the host-said case where "Show images" still has
   * pictures to load — the button keeps its place above the body, the box does not (`mb-bar-quiet`).
   * `proseable` is NOT here: it is the frameless flip, which now lives as its own quiet control
   * after the body, so a plain letter with nothing to report shows no bar at all.
   */
  const controlsOnly = (hostTakesNotice && hasBlocked && canLoad) || canRetryPictures;
  const hostTakesAdapt = adaptSlot !== undefined;
  const showBar = barSaysIt || (!hostTakesControls && ((canAdapt && !hostTakesAdapt) || controlsOnly));
  /**
   * IS WHAT THE READER IS LOOKING AT DARK? Not the same question as `dark`, which is only
   * whether the FILTER is on. A mail the sender drew dark is dark on screen with no filter at
   * all, and the surround has to match that too or a dark newsletter sits in a light frame.
   */
  const surfaceDark = themeDark && (dark || !adaptable);
  // Outside the frame: the frame's own document runs no script and draws no app control.
  const historyToggle = (
    <HistoryToggle open={historyOpen} controls={sheetId} onToggle={toggleFrameHistory} />
  );
  const adaptToggle = (
    <button
      type="button"
      className="mb-bar-btn"
      aria-pressed={original}
      title={original ? COPY.darkAdaptTitle : COPY.darkOriginalTitle}
      onClick={() => setOriginal(!original)}
    >
      {original ? COPY.darkAdapt : COPY.darkOriginal}
    </button>
  );

  return (
    <div className="mb" ref={shellRef} data-look={look}>
      {proseView && mail.rich ? <style href="ohmail-screen-pictures" precedence="default">{SCREEN_PICTURES}</style> : null}
      {showBar ? (
        <div
          className={hostTakesNotice ? "mb-bar mb-bar-quiet" : "mb-bar"}
          /* A live region only while a sentence lives here; a row of controls announces nothing. */
          role={hostTakesNotice ? undefined : "status"}
        >
          {barSaysIt ? (
            <svg className="mb-bar-icon" viewBox="0 0 16 16" aria-hidden="true" fill="none"
              stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
              <path d="M2 8s2.4-4 6-4 6 4 6 4-2.4 4-6 4-6-4-6-4Z" />
              <circle cx="8" cy="8" r="1.7" />
              <path d="m3 13 10-10" />
            </svg>
          ) : null}
          {hostTakesNotice ? null : (
            /* The sentences are `said`, chosen above the returns by `sayBlocked` — the same
               choice the host's glyph reads, so the two can never disagree. Empty when nothing
               was refused (a dark-toggle-only bar): the span still takes the flex space, which is
               what pushes the toggle to the right. */
            <span className="mb-bar-text">
              {said?.lead}
              {said?.hit ? (
                <>
                  {" "}
                  <span className="mb-bar-hit">{said.hit}</span>
                </>
              ) : null}
              {/* LAST, ALWAYS. The browser-level test of this bar reads the FIRST number in it
                  and holds that against the remote images the message names; a stylesheet count
                  in front of that would make the guard measure the wrong thing. */}
              {said?.sheet ? (
                <>
                  {said.spaceBeforeSheet ? " " : null}
                  {said.sheet}
                </>
              ) : null}
            </span>
          )}
          {/* "Show images" is SUPPRESSED on the frameless path (`canLoad` reads `!proseView`),
              because that rendering draws no images at all — the button would consent to
              something and then show nothing, which is the objection `canAdapt` answers for the
              dark toggle. The route to those images is "Show original" beside it, which brings
              the frame back and takes this button with it. */}
          {(canLoad || canRetryPictures) && !hostTakesControls ? (
            <button type="button" className="mb-bar-btn" onClick={canRetryPictures ? retryPictures : onLoadRemote}>
              {canRetryPictures ? COPY.retryImages : COPY.show}
            </button>
          ) : null}
          {/* The dark-viewer toggle. Only meaningful in a dark theme — in light there is
              nothing to adapt — so it is absent otherwise. `aria-pressed` reports whether the
              reader has forced the original light rendering for this message. */}
          {canAdapt && !hostTakesAdapt && !hostTakesControls ? adaptToggle : null}
        </div>
      ) : null}
      {canAdapt && adaptSlot && !hostTakesControls ? createPortal(adaptToggle, adaptSlot) : null}

      {frameFold !== null && frameFold.at === "leading" && !hostTakesControls ? historyToggle : null}
      {proseView ? (
        /* A LETTER, in the app's own type — no frame, no sheet, no measurement pass, and NEVER
           a markup string. `rich` is the walker's node tree (tables, lists, real anchors),
           rendered by `BodyText` element by element; when it is null — the walk refused, or the
           mail had no structure worth keeping — the text part renders exactly as it always has.
           See `proseView` above. */
        mail.fold?.rich
          ? <BodyText text={text} rich={mail.rich} richHistory={mail.fold.rich} onOpenEnvelope={onOpenEnvelope} ownImages={ownImages} foldKey={foldId} {...asking} />
          : mail.fold
            ? <BodyText text={text} foldKey={foldId} htmlFold={mail.fold.at} subject={subject} envelope={envelope} onOpenEnvelope={onOpenEnvelope} {...asking} />
            : <BodyText text={text} rich={mail.rich} ownImages={ownImages} htmlFold={mail.historyAt} subject={subject} envelope={envelope} onOpenEnvelope={onOpenEnvelope} {...asking} />
      ) : (
        /* `data-dark` themes the sheet the frame sits on — the chrome this file owns — to match
           the transform inside the frame, so a short mail's surround does not read as a light
           hole in a dark panel. It follows the per-message override, not just the theme. */
        <div className="mb-sheet" id={sheetId} data-dark={surfaceDark ? "1" : undefined} data-inverted={dark ? "1" : undefined}>
          <iframe
            /**
             * A DIFFERENT DOCUMENT IS A DIFFERENT ELEMENT — see {@link frameIdentity}. Re-using
             * one frame across a reading session leaves every document it has held on that
             * frame's back/forward list, and WebKit keeps those alive whole. The key makes React
             * take the old frame out of the document instead, which is the one thing that
             * releases the render tree, the layers and the decoded pictures with it.
             */
            key={shownKey ?? mail.frameKey}
            ref={attachFrame}
            /* A NEW DOCUMENT'S ELEMENT IS INSERTED AT THE CARRIED HEIGHT, as `attachFrame` picks it.
               The ref is set only after the insertion, and a layout between the two saw the new frame
               at the stylesheet's floor: a letter above the reading line shrank by thousands of px
               for that layout and the column's scroll was clamped. */
            style={{ height: heightRef.current || seedHeight.current || undefined }}
            className="mb-frame"
            title={COPY.frameTitle}
            sandbox={FRAME_SANDBOX}
            referrerPolicy="no-referrer"
            srcDoc={shownDoc ?? mail.doc}
            onLoad={() => {
              /* THE SENDER'S LINKS leave as the new-window request each `target=_blank` click
                 makes: a browser answers it with a tab, the desktop shell through `popup_route`
                 (`engine.rs`). No listener goes on this document — WebKit calls none in a frame
                 sandboxed without scripts. A marked link the page asks about gets its ask page
                 here, before anything else reads the document. */
              disarm.current?.();
              const copy = askCopy();
              const frame = frameRef.current;
              const releaseAsks = armAsks(frame?.contentDocument, (url) => askPage(url, copy), askHref);
              const releaseWrite = frame && askInPage ? armWrite(frame) : undefined;
              const releaseFocus = frame && armLetterFocus(frame);
              const doc = frame?.contentDocument;
              disarm.current = () => {
                if (doc) proxiedImages.release(doc);
                releaseAsks();
                releaseWrite?.();
                releaseFocus?.();
              };
              flushRenderedLinks();
              if (pictures && frame?.contentDocument) showPictures(frame.contentDocument, mail.blocked, pictures);
              setLoadedKey(shownKey);
              measure();
              setFailedPictures(null);
              proxiedImages.admit(doc, (failed) => {
                if (frameRef.current?.contentDocument === doc) setFailedPictures(failed ? doc ?? null : null);
              }, proxy?.resolveImage, (write) => {
                // The dark colours of a long letter are written from what its styles say: taken off, and read anew.
                if (doc) releaseDarkPaint(doc);
                write();
                if (doc) fitDarkPaint(doc, scrollAncestors);
              });
            }}
          />
        </div>
      )}
      {/* The framed body's end is the sheet's foot (its quote included), marked only once this
          document loaded and measured: before that the frame stands at its default height and its
          foot is no end at all. Until then a plain node holds its place in the body's flex column,
          so the column's gap above the end never comes and goes while a new document loads. The
          prose path marks its own. */}
      {proseView || frameKey === null ? null : loadedKey === frameKey ? <OwnEnd /> : <span aria-hidden="true" className="own-end" />}
      {frameFold !== null && frameFold.at === "trailing" && !hostTakesControls ? historyToggle : null}

      {/* THE FRAMELESS DEFAULT IS REVERSIBLE, PER MESSAGE — a quiet text control AFTER the body,
          not a button in a bar. Mail that declares no canvas is set in the app's own type by
          default; this is the one press to the sender's own layout (and back), offered whichever
          way the message is currently shown. A prose letter with nothing blocked shows no bar, so
          this control — quiet, and out of the way under the letter — is the whole of the chrome
          it carries. See `COPY.design` for why it is a press, not something read off a setting. */}
      {proseable && !hostTakesControls ? (
        <button
          type="button"
          className="mb-flip"
          aria-pressed={showOriginal}
          title={showOriginal ? COPY.plainTitle : COPY.designTitle}
          onClick={toggleFormat}
        >
          {showOriginal ? COPY.plain : COPY.design}
        </button>
      ) : null}
    </div>
  );
}

/**
 * WebKit runs no event listener inside the script-free letter. A native disclosure
 * still responds to mouse, touch and keyboard. Observe only the controls we make
 * here, from the parent, and reset them for a second press. Native shells already
 * receive a mailto through their new-window delegate.
 */
function armWrite(frame: HTMLIFrameElement): () => void {
  const doc = frame.contentDocument;
  const destinations = new Map<Element, string>();
  const changes = new MutationObserver((records) => {
    for (const { target } of records) {
      const control = target as HTMLDetailsElement;
      const raw = destinations.get(control);
      if (!control.open || !raw) continue;
      control.open = false;
      writeMailto(frame.ownerDocument, raw);
    }
  });
  if (doc) for (const anchor of doc.querySelectorAll("a[href]")) {
    const raw = mailtoTargetOf(anchor.getAttribute("href") ?? "");
    if (!raw) continue;
    const control = doc.createElement("details");
    const summary = doc.createElement("summary");
    control.style.display = "inline";
    summary.style.cssText = "display:inline;cursor:pointer;list-style:none;text-decoration:underline";
    summary.setAttribute("role", "link");
    anchor.removeAttribute("href");
    anchor.replaceWith(control);
    control.append(summary);
    summary.append(anchor);
    destinations.set(control, raw);
    changes.observe(control, { attributes: true, attributeFilter: ["open"] });
  }
  return () => changes.disconnect();
}
