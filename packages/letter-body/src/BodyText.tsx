"use client";

/**
 * The message body as prose — paragraphs, quoted reply chains, and real links. The one expression
 * `<p className="msg-body">{body.text}</p>` rendered mail as a wall of raw text. {@link classifyLine}
 * reads the quote depth per line, {@link toBlocks} groups by depth, {@link toTree} folds contiguous
 * quoted material into one `.msg-quote` per level (per-block wrappers drew a picket fence — one bar
 * per paragraph); the sender's own line breaks inside a block survive under `white-space: pre-line`.
 * The nesting is real DOM nesting, which is why {@link MAX_QUOTE_DEPTH} exists: a pathological
 * `">".repeat(50000)` line must clamp to a handful of wrappers. Render-time, not ingest: the stored
 * text is the search corpus and the dedup key's input — rewriting it would force a backfill.
 */

/**
 * React elements only — no `dangerouslySetInnerHTML`, no HTML string anywhere in this file, not as
 * an intermediate value: `security-headers.ts` states the invariant this file is half of — no
 * untrusted markup string reaches a DOM sink; sender bytes enter the document only as React text
 * nodes and constructed attributes (an `href` built from a parsed `URL`). The rich path renders
 * structure without markup: `MessageBody`'s walker re-reads the SANITIZED document through a second,
 * narrower allow-list and emits the {@link BodyNode} superset — no sender `style`, `class`, `width`
 * or `id` survives. A plain `<a>` and never `next/link`: `next/link` prefetches, and a body that
 * fetches anything on render is the tracker-pixel behaviour the product exists to stop.
 */

/**
 * The quoted history is folded, because the reader has read it: the shared detector
 * (`quotedHistoryOfText`, or `MessageBody`'s html reading handed down as {@link RichFold}) says
 * where it starts and ends, and it sits behind one quiet toggle. Never on a body that is nothing
 * but history, never over inline answers; collapsed means NOT IN THE DOM, not hidden by style — a
 * folded tracking URL must not become an anchor until asked for.
 */
import { Fragment, memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { BODY_PAGE_CHARS, pageEnd, pageEnds, type TagHueName } from "@ohmail/ui/body-parts";
import { LetterHistoryHandle } from "@ohmail/ui/mail";
import { QUOTED_HISTORY_LIMITS, quotedHistoryOfText, type QuotedAt, type QuotedHint, type QuotedVerdict } from "@ohmail/client-engine/letter-layout";
import { externalLinksEnabled, mailtoTargetOf, proseDestination, writeMailto } from "@ohmail/app-logic/session/open-external";
import { contactRuns } from "./contact-runs";
import { bodyCopy, bodyFormatLocale } from "./words";
import { RenderedLinks } from "./rendered-links";
import { ASK_ATTR, useAskPage } from "./link-ask";

/**
 * Leading email quote markers — up to a little indent, then one or more `>` each optionally
 * followed by a space. The number of `>` is the quote DEPTH; the rest of the line is its content.
 * `> `, `>>`, `> > ` all parse to the depth the reader means. A `>` that introduces a quantity
 * floor (`>= 18`, `>=20`, `>= -5 °C`, `>=+3%`, `>= €50`, `>= CHF 100`, `>= .5 mg`) is prose, not a marker — the
 * lookahead stops consuming there. After the equals: horizontal whitespace (Unicode space
 * separators too), optional sign, optional currency symbol or three-letter code with spacing, optional decimal
 * mark and a digit. A quoted formula (`>=SUM(total)`) or an equals ruler keeps its marker.
 */
const QUOTE_PREFIX =
  /^[ \t]{0,3}((?:>(?!=[\t\p{Zs}]*[+\-\u2212]?(?:(?:\p{Sc}|[A-Z]{3})[\t\p{Zs}]*)?[.,]?\p{Nd})[ \t]?)+)/u;

/**
 * Attribution lines — the sentence saying who wrote the block below, in the forms real mail uses:
 * "On <date>, Alice <a@x> wrote:", "Am <date> schrieb Alice:", "Le <date>, Alice a écrit :", the
 * forwarded-header block (Von/From, Gesendet/Sent, An/To, Betreff/Subject) and the
 * "-----Original Message-----" / "Ursprüngliche Nachricht" separator. Rendered as a quiet
 * separator rather than prose, so each quoted block's author stays legible. Anchored and bounded: a
 * match needs the whole short line to be the attribution shape, so an ordinary sentence that merely
 * contains "wrote" or a colon is left as prose.
 */
const ATTRIBUTION: RegExp[] = [
  /^on\b.*\bwrote:$/i,
  /^am\b.*\bschrieb.*:$/i,
  /^le\b.*\ba\s+écrit\s*:$/i,
  /^el\b.*\bescribió\s*:$/i,
  /^[-_]{2,}.*(original message|original-nachricht|urspr[üu]ngliche nachricht|weitergeleitete nachricht|forwarded message).*$/i,
  /^(von|from|gesendet|sent|an|to|betreff|subject|datum|date|cc|bcc|reply-to|antwort an|de|para|asunto|enviado|répondre à)\s*:\s?\S/i,
];

export function isAttribution(content: string): boolean {
  const s = content.trim();
  if (s.length === 0 || s.length > 400) return false;
  return ATTRIBUTION.some((re) => re.test(s));
}

interface ClassifiedLine {
  depth: number;
  /** The line with its quote markers stripped — what the reader is meant to read. */
  content: string;
  blank: boolean;
  attribution: boolean;
}

/** Strip the quote markers off one line and read its depth + role. */
function classifyLine(raw: string): ClassifiedLine {
  const m = QUOTE_PREFIX.exec(raw);
  const depth = m ? (m[1]!.match(/>/g) ?? []).length : 0;
  const content = m ? raw.slice(m[0].length) : raw;
  const blank = content.trim().length === 0;
  return { depth, content, blank, attribution: !blank && isAttribution(content) };
}

/**
 * A rendered block — a maximal run of consecutive non-blank lines that share a quote depth and a
 * role. A blank line, a depth change or a role change ends the block. Lines are joined with `\n`
 * and rendered under `white-space: pre-line`, so the sender's own line breaks survive INSIDE a
 * block while quote depth and attribution give the block its shape.
 */
interface Block {
  blankLinesBefore: number;
  depth: number;
  attribution: boolean;
  text: string;
}

function toBlocks(lines: ClassifiedLine[]): Block[] {
  const blocks: Block[] = [];
  let run: ClassifiedLine[] = [];
  let blankLinesBefore = 0;
  const flush = (): void => {
    if (run.length === 0) return;
    const head = run[0]!;
    blocks.push({
      blankLinesBefore,
      depth: head.depth,
      attribution: head.attribution,
      text: run.map((l) => l.content).join("\n"),
    });
    run = [];
    blankLinesBefore = 0;
  };
  for (const ln of lines) {
    if (ln.blank) {
      flush();
      blankLinesBefore++;
      continue;
    }
    const head = run[0];
    if (head && (head.depth !== ln.depth || head.attribution !== ln.attribution)) flush();
    run.push(ln);
  }
  flush();
  return blocks;
}

/**
 * How deep the RENDERED nesting may go. Content deeper than this renders inside the deepest
 * container — the words always survive; only the count of wrappers is clamped. Real mail
 * rarely quotes past three or four levels, so the clamp is invisible on anything a person
 * wrote and load-bearing on `">".repeat(50000)`, which would otherwise become fifty thousand
 * nested elements built synchronously on the thread that paints the app.
 */
export const MAX_QUOTE_DEPTH = 6;

/**
 * A block whose lines are columns is preformatted, not prose. Plain-text receipts line values up
 * with space runs and the alignment IS the content — "Pro plan      15.00" and "Pro plan 15.00"
 * are different documents; `white-space: pre-line` collapses intra-line runs, so a column-shaped
 * block becomes the same {@link PreNode} a code block arrives as (`test/message-body-code.test.ts`
 * holds that construction; `test/body-text-columns.test.ts` this classification). A column gap is
 * three-plus spaces or a tab, interior — two spaces after a period is a typing habit, and `\S` on
 * both sides keeps invisible trailing whitespace from voting. The BLOCK decides, not the line: two
 * gap-carrying lines and half the block, leaning conservative; no cross-line alignment detection.
 */
const COLUMN_GAP = /\S(?: {3,}| *\t[ \t]*)(?=\S)/;

function isColumnar(block: Block): boolean {
  if (block.attribution) return false;
  const lines = block.text.split("\n");
  if (lines.length < 2) return false;
  let gaps = 0;
  for (const line of lines) if (COLUMN_GAP.test(line)) gaps += 1;
  return gaps >= 2 && gaps * 2 >= lines.length;
}

/** One paragraph (or attribution line) of the rendered body. */
export interface ParagraphNode { kind: "para"; block: Block }
/** One quote container: everything quoted at `depth` within one contiguous quoted run. */
export interface QuoteNode { kind: "quote"; depth: number; children: BodyNode[] }

/**
 * ── THE RICH NODES — what `MessageBody`'s walker emits for a prose-classified html part ────
 *
 * Every kind below is a STRUCTURE, never a string of markup: the walker reads the sanitized
 * document and this file constructs each element itself, so a sender's byte can only ever be
 * the `text` of a {@link TextRun} — a React text node — and every attribute on the rendered
 * elements ({@link LinkRun.href}, the bounded spans on {@link TableCellNode}) is a value this
 * code computed, not one it copied. That property is the whole reason the model exists; a
 * field that carried sender markup or a sender attribute would dissolve it.
 */
export interface TextRun { kind: "text"; text: string }
export interface LineBreak { kind: "break" }
/**
 * Inline emphasis — `strong`/`b`, `em`/`i`, `u` —, words crossed out, raised or lowered, and `code`, folded to one
 * kind per meaning.
 *
 * `code` sits with the emphasis kinds because it has their shape and their job: it marks a run
 * of the sentence as literal characters — a path, a header name, a flag — rather than words.
 * The BLOCK form is {@link PreNode}, which is a different thing and is not built out of these.
 */
export interface StyledRun { kind: "strong" | "em" | "underline" | "struck" | "raised" | "lowered" | "code"; children: InlineNode[] }
/**
 * A link that passed {@link anchorFor} — the same single gate the plain-text path uses; a
 * rejected href never becomes a node at all, its label stays in the surrounding run as text.
 * An html anchor can name a different site (the sender writes the label),
 * so the anti-phishing disclosure travels with the node: `elsewhere` is
 * `textDisagreesWithHref`'s answer, and the renderer prints `host` beside the label when it
 * is true — the framed path's marker, natively.
 */
export interface LinkRun {
  kind: "link";
  /** Constructed from a parsed `URL` by {@link anchorFor} — never the sender's raw bytes. */
  href: string;
  /** The real destination's host, for the title and the disagreement disclosure. */
  host: string;
  /** The visible label names a DIFFERENT host — say the real one out loud. */
  elsewhere: boolean;
  children: InlineNode[];
}
/**
 * A picture that is part of the message itself — a `cid:` part the sanitize pass resolved, or the
 * sender's own embedded `data:` image. `src` is a value the walker COPIED off the sanitized,
 * post-passed document, where the only srcs that pass {@link inlineImageAdmitted} are ones the
 * resolve step wrote (gated) or the sender's own small-raster bytes; the renderer below re-tests the
 * SAME gate before constructing the element, so a node built by anything else still cannot put a
 * `javascript:` or `data:text/html` into the app document. `alt` renders only as a React text node.
 */
export interface ImageRun {
  kind: "image";
  src: string | null;
  alt: string;
  size?: { width: number; height: number };
}
export const IMAGE_PLACEHOLDER_PX = 120;
/**
 * The writer's coloured words — an answer typed in red under a question — in one of the palette's
 * inks, picked from the sender's colour by the walker; `plain` is the reader's own ink again
 * inside a coloured run. A name this code chose, never the sender's value.
 */
export interface InkRun { kind: "ink"; tone: TagHueName | "plain"; children: InlineNode[] }
export type InlineNode = { kind: "write"; href: string; children: InlineNode[] } | TextRun | LineBreak | StyledRun | LinkRun | ImageRun | InkRun;

/**
 * The `data:` shape an embedded image's `src` may take — the sender's own pictures, and the ones
 * the phone mints: a base64 `data:` URI of one of the four raster types. ONE VALUE, ENFORCED AT
 * BOTH SINKS through {@link inlineImageAdmitted} — `MessageBody`'s post-pass before the attribute
 * write into the frame document, {@link renderInline} again before constructing the app-document
 * element: widen it to `/./` and both open at once, which is what the mutation in
 * `test/message-body-cid-images.test.tsx` proves it against. It lives HERE because this file is
 * the prose sink; `MessageBody` imports it rather than keeping a second spelling that could drift.
 */
export const INLINE_IMAGE_SRC = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

const INLINE_OBJECT_URL = /^blob:/;

/** No embedded picture of the message's own: what a body with no map, or the text part, admits. */
export const NO_OWN_IMAGES: ReadonlySet<string> = new Set();

/**
 * AN EMBEDDED PICTURE'S SRC, AT EVERY SINK: an {@link INLINE_IMAGE_SRC} `data:` URI, or a `blob:`
 * URL that is one of THIS message's own map values (`own`: what its engine minted on a browser
 * door). Membership, never the scheme alone — a `blob:` that is not this message's is refused like
 * a missing picture, so another message's picture never draws here.
 */
export function inlineImageAdmitted(src: string, own: ReadonlySet<string>): boolean {
  return INLINE_IMAGE_SRC.test(src) || (INLINE_OBJECT_URL.test(src) && own.has(src));
}

/**
 * A run of rich inline content, and WHAT CONTAINED IT decides its spacing.
 *
 * `"paragraph"` is a real `<p>` (and a list item, spaced by the list's own rule): a block the
 * sender meant as a paragraph. `"line"` is everything else, and `<div>` is the case that matters —
 * mail clients compose one `<div>` per LINE, with `<div><br></div>` for a double return. Spacing
 * those as paragraphs put a blank line between every line while the writer's own blank lines
 * vanished. A line has no spacing of its own; the blank lines are the ones the sender wrote.
 * `attribution` re-uses the plain path's role and style and outranks both.
 */
export interface RichParagraphNode {
  kind: "rich";
  blank?: true;
  paragraphBreak?: true;
  attribution: boolean;
  spacing: "paragraph" | "line";
  children: InlineNode[];
}
/** `h1`–`h6`, rendered at the app's own scale — a mail heading is not a page heading. */
export interface HeadingNode { kind: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[] }
export interface RuleNode { kind: "rule" }
/**
 * A preformatted block — `pre`, how a code block, header dump or stack trace arrives (usually
 * `pre > code`). TEXT, not children, and that carries the kind's whole meaning: a `pre`'s content is
 * its literal characters — the indentation is the structure — so the walker flattens the subtree to
 * the string the reader is meant to see, rendered as one React text node. Inline emphasis inside a
 * code block is dropped: it costs a reader of source nothing, and keeping it would mean deciding how
 * a bold run interacts with preserved whitespace.
 */
export interface PreNode { kind: "pre"; text: string; blankLinesBefore?: number; columns?: true }
/** `ul`/`ol`; each item is its own block list, so nested lists nest. */
export interface ListNode {
  kind: "list";
  ordered: boolean;
  compact?: true;
  items: BodyNode[][];
  /** The sender's own step numbers where written: the ol's start, and each item's value by index. */
  start?: number;
  itemValues?: readonly (number | undefined)[];
  /** Counted in letters or Roman numbers: the ol's `type`. Absent: figures. */
  letters?: "a" | "A" | "i" | "I";
}
/** Spans are PARSED, BOUNDED INTS — see `MessageBody`'s `boundedSpan` — never sender strings. */
export interface TableCellNode { header: boolean; colSpan: number; rowSpan: number; children: BodyNode[] }
export interface TableRowNode { cells: TableCellNode[] }
export interface TableNode { kind: "table"; rows: TableRowNode[] }

export type BodyNode =
  | ParagraphNode
  | QuoteNode
  | RichParagraphNode
  | HeadingNode
  | RuleNode
  | ListNode
  | PreNode
  | TableNode;
/**
 * Fold the flat block list into the tree the reader means. A stack of open containers tracks the
 * current quote depth; each block continues the container at its depth (the merge that ends
 * one-bar-per-paragraph fragmentation), opens deeper containers, or closes them (depth dropped, or
 * depth-0 prose ended the quoted run). Blank lines never reach this function: they end BLOCKS in
 * `toBlocks`, deliberately not containers — a blank quoted line separates a quoted message's
 * paragraphs, not the message.
 */
function toTree(blocks: Block[]): BodyNode[] {
  const top: BodyNode[] = [];
  const stack: QuoteNode[] = [];
  for (const block of blocks) {
    const depth = Math.min(block.depth, MAX_QUOTE_DEPTH);
    while (stack.length > depth) stack.pop();
    while (stack.length < depth) {
      const quote: QuoteNode = { kind: "quote", depth: stack.length + 1, children: [] };
      (stack.length === 0 ? top : stack[stack.length - 1]!.children).push(quote);
      stack.push(quote);
    }
    // Column-shaped blocks take the preformatted kind at ANY depth — a quoted receipt has
    // the same alignment to lose as an unquoted one. See {@link isColumnar}.
    (depth === 0 ? top : stack[stack.length - 1]!.children).push(
      isColumnar(block) ? { kind: "pre", columns: true, text: block.text, blankLinesBefore: block.blankLinesBefore } : { kind: "para", block },
    );
  }
  return top;
}

/**
 * The toggle's two labels and a link's hover title. `liveCopy`, not `useTranslations`, for the same
 * reason as `MessageBody.COPY`: this component renders bare — no intl provider — in a dozen unit
 * tests, and the hook throws without one. `test/locale-shim-parity.test.ts` holds this table and the
 * `bodyText` catalogue namespace to the same key set and English sentences. `linkTitle` is the hover
 * sentence for a link whose text is not its destination — the one place the body says where a press
 * will take you; it was a template literal, so it spoke English wherever the reader was.
 */
const EN = {
  show: "Show quoted text",
  hide: "Hide quoted text",
  linkTitle: (host: string) => `Goes to ${host}`,
  more: (percent: string) => `Show more (${percent}% shown)`,
};
export const COPY: typeof EN = bodyCopy("bodyText", EN, { linkTitle: ["host"], more: ["percent"] });

/**
 * A CANDIDATE, NOT A DECISION. This matches anything shaped like `scheme:rest`, INCLUDING `javascript:` and `data:`.
 * That is on purpose and it is the whole design: if the pattern itself only ever matched `https?://`, the scheme rule
 * would be an invisible property of a regex nobody can watch fail, and `test/body-text.test.ts` case 1 would pass
 * vacuously. The rejection happens in one named place ({@link anchorFor}), where it can be deleted and watched go
 * red. Keep apostrophes in paths. Exclude whitespace, double quotes and angle brackets. Brackets and parens ARE allowed inside —
 * `http://[::1]:8080/x` is a real URL — and are stripped only from the END, which is what unwraps the `text [url]`
 * pairs `htmlToText` emits.
 */
// Match a complete labelled link first, including paired parentheses in a path.
// Keep the label bounded and the alternatives for each path character disjoint.
const URL_CANDIDATE = /\[([^\[\]\r\n]{0,128})\]\(([a-zA-Z][0-9a-zA-Z+.-]{1,31}:(?:[^\s<>"`()]|\([^\s<>"`()]*\))+)\)|[a-zA-Z][0-9a-zA-Z+.-]{1,31}:[^\s<>"`]+/g;
// Only ordinary words can replace a destination. A domain, URL or directional control shows the real host.
const WORD_LABEL = /^[\p{L}\p{M}\p{N} '’&!?-]+$/u;

/**
 * THE ALLOW-LIST, AND IT IS THE ONLY GATE.
 *
 * There is deliberately no second check (a non-empty host, say) that would also happen to
 * reject `javascript:`. Two overlapping guards read as belt-and-braces and behave as neither:
 * deleting one leaves the test green, so neither one is ever proven to do anything. For
 * `http:`/`https:` the WHATWG parser already guarantees a host — `new URL("https://")` throws
 * — so this line is sufficient on its own, and it is therefore the line the mutation removes.
 */
const SAFE_PROTOCOLS = ["https:", "http:"];

/** How much of the path/query survives in the visible label before the ellipsis. */
const MAX_TAIL = 32;

/**
 * A bare link always starts with the parsed host. User information is never part of it.
 */
function labelOf(url: URL, compact: boolean): string {
  const tail = `${url.pathname}${url.search}${url.hash}`;
  const rest = tail === "/" ? "" : tail;
  if (compact && rest.length > MAX_TAIL) return url.host + "…";
  return url.host + (rest.length > MAX_TAIL ? `${rest.slice(0, MAX_TAIL)}…` : rest);
}

/**
 * An anchor for this candidate, or `null` for "leave it as text".
 *
 * THE SAFE BRANCH IS THE DEFAULT BRANCH: every path out of here that is not an explicit
 * `https:`/`http:` returns `null`, including the parse failure. A `catch` that renders the
 * substring as a link anyway is the untested branch that ships `javascript:`.
 */
export function anchorFor(candidate: string, compact = false): { href: string; label: string; host: string } | null {
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (!SAFE_PROTOCOLS.includes(url.protocol)) return null;
  return { href: url.href, label: labelOf(url, compact), host: url.host };
}

/**
 * What a body's nodes draw, which it reports as on screen (`rendered-links.ts`): every href, and the
 * marked ones among them ({@link LinkRun.elsewhere}), which the desktop shell asks about before it
 * opens one. `askPage`: on a page that asks in a tab of its own (the web), the ask page a marked
 * link opens instead of its address (`link-ask.ts`).
 */
interface DrawnLinks {
  /** A finger reads: the letter's telephone numbers and addresses can be pressed (`contact-runs.ts`). */
  contacts?: boolean;
  compact?: boolean; hrefs: string[]; asks: string[]; askPage?: (url: string) => string; askHref?: (url: string) => string }

/** A marked link on the web: it opens the ask page, never its address, and has no href until that exists. */
function AskedLink({ url, page, hosted, title, children }: {
  url: string; page: (url: string) => string; hosted?: (url: string) => string; title: string; children: ReactNode;
}) {
  const href = useAskPage(url, page, hosted);
  return (
    <a className="msg-link" href={href ?? undefined} {...{ [ASK_ATTR]: url }} target="_blank" rel="noopener noreferrer" title={title}>
      {children}
    </a>
  );
}

/** Whether the page is read on a phone or a tablet, as its host stamped it on the root. */
function byTouch(): boolean {
  if (typeof document === "undefined") return false;
  const { touch, device } = document.documentElement.dataset;
  return touch === "1" && device !== "desktop";
}

/**
 * The letter's words with its telephone numbers and addresses as links. A number says itself where it leads, and the
 * phone asks before it calls. An address leads to a map the sender did not name, so it is a marked link: the web asks
 * on its page and the shell in its own question, both with the map's address in full, before anything is opened.
 * `before` and `after` are the words right beside this text in a formatted letter, see {@link contactRuns}.
 */
function withContacts(text: string, keyBase: string, links: DrawnLinks, before = "", after = ""): ReactNode[] {
  if (!links.contacts) return [text];
  const out: ReactNode[] = [];
  let cursor = 0;
  for (const run of contactRuns(text, before, after)) {
    const key = `c${keyBase}-${run.at}`;
    let drawn: ReactNode;
    if (run.kind === "phone") {
      drawn = <a key={key} className="msg-link" href={run.href}>{run.text}</a>;
    } else if (links.askPage || externalLinksEnabled()) {
      links.hrefs.push(run.href);
      links.asks.push(run.href);
      const title = COPY.linkTitle(new URL(run.href).host);
      drawn = links.askPage
        ? <AskedLink key={key} url={run.href} page={links.askPage} hosted={links.askHref} title={title}>{run.text}</AskedLink>
        : <a key={key} className="msg-link" href={run.href} target="_blank" rel="noopener noreferrer" title={title}>{run.text}</a>;
    } else continue;
    if (run.at > cursor) out.push(text.slice(cursor, run.at));
    out.push(drawn);
    cursor = run.at + run.text.length;
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

/**
 * Linkify only destinations accepted by the same gate for both spellings.
 */
function linkify(block: string, keyBase: string, links: DrawnLinks): ReactNode[] {
  const out: ReactNode[] = [];
  let cursor = 0;
  let n = 0;

  for (const match of block.matchAll(URL_CANDIDATE)) {
    const raw = match[0];
    const start = match.index ?? 0;
    const label = match[1]?.trim();
    const candidate = match[2] ?? proseDestination(raw, block[start - 1]);
    if (!candidate) continue;
    if (label === undefined && mailtoTargetOf(candidate)) {
      if (start > cursor) out.push(...withContacts(block.slice(cursor, start), `${keyBase}-${cursor}`, links));
      out.push(
        <button key={`write${keyBase}-${n++}`} type="button" className="msg-link"
          onClick={(event) => writeMailto(event.currentTarget.ownerDocument, candidate)}>
          {candidate}
        </button>,
      );
      cursor = start + candidate.length;
      continue;
    }
    const anchor = anchorFor(candidate, links.compact);
    // Rejected: `cursor` is not advanced, so the substring stays inside the surrounding text
    // run and reaches the DOM as a text node — visible, inert, exactly as the sender wrote it.
    if (!anchor) continue;

    if (start > cursor) out.push(...withContacts(block.slice(cursor, start), `${keyBase}-${cursor}`, links));
    links.hrefs.push(anchor.href);
    out.push(
      <a
        key={`l${keyBase}-${n++}`}
        className="msg-link"
        href={anchor.href}
        title={label === undefined ? undefined : COPY.linkTitle(anchor.host)}
        target="_blank"
        rel="noopener noreferrer"
      >
        {label === undefined ? anchor.label : WORD_LABEL.test(label) ? label : anchor.host}
      </a>,
    );
    cursor = start + (label === undefined ? candidate.length : raw.length);
  }

  if (cursor < block.length) out.push(...withContacts(block.slice(cursor), `${keyBase}-${cursor}`, links));
  return out;
}

/**
 * The shared body renderer — the focused message in the shared Reader AND the conversation siblings in the conversation column (`packages/app/src/reader`).
 * ONE COMPONENT, BOTH SURFACES, on purpose. "Built, tested, unreachable" — the fix landing on the pane while the
 * thread below it keeps dumping raw text — is a shape this repo has shipped five times, and a second copy of this
 * logic is how it happens a sixth. Returns a fragment of `<p>` rather than its own wrapper: the caller owns the
 * container and its class (`.msg-body`, `.hm-body`), which are what the existing pane and screener assertions select
 * on, and what carries the surface's own type scale.
 */
/**
 * Rich inline content, as React elements. A `text` run renders as a bare string — a React
 * TEXT NODE, which is the sink invariant made concrete — and every element here is one this
 * function created with attributes it computed. The anchor mirrors the plain path's
 * (`target`/`rel`/class) with one addition: when the sender's label names a different host
 * than the destination ({@link LinkRun.elsewhere}), the real host is printed beside it — the
 * framed path's anti-phishing marker, carried natively.
 */
/** The same report, and no link of the app's own inside a link or a piece of code. */
const bare = (links: DrawnLinks): DrawnLinks => (links.contacts ? { ...links, contacts: false } : links);

/** How many characters of a neighbouring piece a number is judged with. */
const BESIDE = 40;

/**
 * The words of an inline piece nearest to one of its sides, for the piece beside it ({@link contactRuns}): a break ends
 * the line, a picture says nothing. Never more than {@link BESIDE} characters, however deep the piece is.
 */
function wordsAt(side: "start" | "end", node: InlineNode, room = BESIDE): string {
  if (node.kind === "break") return "\n";
  if (node.kind === "image") return "";
  if (node.kind === "text") return side === "start" ? node.text.slice(0, room) : node.text.slice(-room);
  let taken = "";
  for (let i = 0; i < node.children.length && taken.length < room && !taken.includes("\n"); i++) {
    const piece = node.children[side === "start" ? i : node.children.length - 1 - i]!;
    const words = wordsAt(side, piece, room - taken.length);
    taken = side === "start" ? taken + words : words + taken;
  }
  return taken;
}

/** The words beside piece `i` on its line, over as many pieces as it takes and out of the piece they all stand in. */
function wordsBeside(side: "start" | "end", nodes: readonly InlineNode[], i: number, outer: string): string {
  const step = side === "start" ? 1 : -1;
  let taken = "";
  for (let at = i + step; at >= 0 && at < nodes.length; at += step) {
    const words = wordsAt(side, nodes[at]!, BESIDE - taken.length);
    taken = side === "start" ? taken + words : words + taken;
    if (taken.length >= BESIDE || taken.includes("\n")) return taken;
  }
  return side === "start" ? (taken + outer).slice(0, BESIDE) : (outer + taken).slice(-BESIDE);
}

/** `before` and `after`: the words beside these pieces on the same line, where they stand inside another. */
function renderInline(nodes: InlineNode[], keyBase: string, own: ReadonlySet<string>, links: DrawnLinks, before = "", after = ""): ReactNode[] {
  return nodes.map((node, i) => {
    const key = `${keyBase}i${i}`;
    const lead = links.contacts ? wordsBeside("end", nodes, i, before) : "";
    const tail = links.contacts ? wordsBeside("start", nodes, i, after) : "";
    switch (node.kind) {
      case "text":
        return links.contacts ? (
          <Fragment key={key}>{withContacts(node.text, key, links, lead, tail)}</Fragment>
        ) : node.text;
      case "break": return <br key={key} />;
      case "strong": return <strong key={key}>{renderInline(node.children, key, own, links, lead, tail)}</strong>;
      case "em": return <em key={key}>{renderInline(node.children, key, own, links, lead, tail)}</em>;
      case "underline": return <u key={key}>{renderInline(node.children, key, own, links, lead, tail)}</u>;
      case "struck": return <s key={key}>{renderInline(node.children, key, own, links, lead, tail)}</s>;
      case "raised": return <sup className="msg-shifted" key={key}>{renderInline(node.children, key, own, links, lead, tail)}</sup>;
      case "lowered": return <sub className="msg-shifted" key={key}>{renderInline(node.children, key, own, links, lead, tail)}</sub>;
      case "ink": return <span className="msg-ink" data-tone={node.tone} key={key}>{renderInline(node.children, key, own, links, lead, tail)}</span>;
      // Literal characters inside a sentence. Faint tint, no border, no highlighting — this is
      // received mail, and the app is not pretending to be an editor for somebody else's source.
      case "code": return <code className="msg-code" key={key}>{renderInline(node.children, key, own, bare(links))}</code>;
      case "write":
        return (
          <button key={key} type="button" className="msg-link" onClick={(event) => writeMailto(event.currentTarget.ownerDocument, node.href)}>
            {renderInline(node.children, key, own, bare(links))}
          </button>
        );
      case "link":
        links.hrefs.push(node.href);
        // Marked: the desktop shell asks before it opens it, as it does a frame's; the web asks in a tab.
        if (node.elsewhere) links.asks.push(node.href);
        if (node.elsewhere && links.askPage) {
          return (
            <AskedLink key={key} url={node.href} page={links.askPage} hosted={links.askHref} title={COPY.linkTitle(node.host)}>
              {renderInline(node.children, key, own, bare(links))}
              <bdi className="msg-link-host" dir="ltr"> ({node.host})</bdi>
            </AskedLink>
          );
        }
        return (
          <a
            key={key}
            className="msg-link"
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            title={COPY.linkTitle(node.host)}
          >
            {renderInline(node.children, key, own, bare(links))}
            {/* Isolated: an override the label leaves open cannot reorder the host. */}
            {node.elsewhere ? <bdi className="msg-link-host" dir="ltr"> ({node.host})</bdi> : null}
          </a>
        );
      case "image": {
        const ratio = node.size ? `${node.size.width} / ${node.size.height}` : undefined;
        if (node.src === null) {
          return (
            <span
              key={key}
              className="msg-img msg-img-placeholder"
              {...(node.alt.trim() ? { role: "img", "aria-label": node.alt } : { "aria-hidden": "true" })}
              style={{
                width: node.size?.width ?? IMAGE_PLACEHOLDER_PX,
                height: node.size ? undefined : IMAGE_PLACEHOLDER_PX,
                aspectRatio: ratio,
              }}
            />
          );
        }
        // THE GATE AT THE SINK — see {@link inlineImageAdmitted}. A node whose src fails it draws
        // nothing (the strip still lists the part); the alt text is the sender's and enters the
        // document only as a React attribute value. `.msg-img` caps the width at the column
        // (message-body.css) — the stored size otherwise, which is what a signature logo wants.
        if (!inlineImageAdmitted(node.src, own)) return null;
        return (
          <img key={key} className="msg-img" src={node.src} alt={node.alt}
            width={node.size?.width} height={node.size?.height} loading="lazy" decoding="async" />
        );
      }
    }
  });
}

/** `links` collects every href the nodes draw, and the marked ones, for the body to report as on screen. */
function renderNodes(nodes: BodyNode[], keyPrefix: string, own: ReadonlySet<string>, links: DrawnLinks): ReactNode[] {
  return nodes.map((node, i) => {
    const key = `${keyPrefix}${i}`;
    switch (node.kind) {
      case "quote":
        // One container per quoted run per level, so the left rule runs unbroken down the whole
        // quoted message instead of restarting at every paragraph. `data-quote-depth` still
        // carries the level for styling hooks and tests; the recursion is bounded by
        // MAX_QUOTE_DEPTH, enforced where the tree is built. The role exposes the quotation
        // boundary to screen readers on both the plain and the rich path.
        return (
          <div className="msg-quote" role="blockquote" data-quote-depth={node.depth} key={key}>
            {renderNodes(node.children, `${key}-`, own, links)}
          </div>
        );
      case "para":
        /* `msg-plain` is the ONE rule that keeps a plain-text letter's own line breaks, and it sits
           on the element holding the `\n`, never on a container: a sibling panel's `.pm-body`, the
           Screener's `.hm-body`, the Trash read and `.mb`'s `white-space: normal` all render this
           same paragraph, and a container copy is how a sibling panel ran a signature together.
           Plain path only — a `rich` run's text nodes are markup whitespace and must collapse. */
        return (
          <p
            className={node.block.attribution ? "msg-attribution msg-plain" : "msg-p msg-plain"}
            key={key}
            style={node.block.blankLinesBefore
              ? { "--blank-lines": node.block.blankLinesBefore } as CSSProperties
              : undefined}
          >
            {linkify(node.block.text, key, links)}
          </p>
        );
      case "rich":
        /* A `p` element for both spellings — this is a run of prose either way, and the CLASS
           carries the only difference there is: `.msg-p` has paragraph spacing, `.msg-line` has
           none. An empty one is a `<p class="msg-line"><br></p>`, which is one line box and so
           exactly one blank line: the shape `<div><br></div>` means everywhere it is written. */
        return (
          <p
            data-paragraph-break={node.paragraphBreak}
            data-blank-line={node.blank}
            className={
              node.attribution ? "msg-attribution" : node.spacing === "line" ? "msg-line" : "msg-p"
            }
            key={key}
          >
            {renderInline(node.children, key, own, links)}
          </p>
        );
      case "heading": {
        // The app's scale, not the sender's: `.msg-h` caps the size (message-body.css), so a
        // newsletter-sized h1 reads as a letter's heading rather than a shout.
        const H = `h${node.level}` as "h1";
        return <H className="msg-h" key={key}>{renderInline(node.children, key, own, links)}</H>;
      }
      case "rule":
        return <hr className="msg-hr" key={key} />;
      case "pre":
        // TWO ELEMENTS, AND THE OUTER ONE IS THE LOAD-BEARING HALF. A code block preserves its
        // whitespace, so it is exactly as wide as its longest line — and a line in received mail
        // can be four thousand characters of base64. `.msg-pre-wrap` is the element that scrolls
        // (message-body.css); the `pre` inside it is free to be as wide as the sender made it,
        // and the pane never grows a horizontal bar. Same construction, same reason, as
        // `.msg-table-wrap` below. Only plain text columns carry links. Code stays literal.
        return (
          <div
            className="msg-pre-wrap"
            key={key}
            style={node.blankLinesBefore
              ? { "--blank-lines": node.blankLinesBefore } as CSSProperties
              : undefined}
          >
            <pre className="msg-pre">{node.columns ? linkify(node.text, key, links) : node.text}</pre>
          </div>
        );
      case "list": {
        const items = node.items.map((item, j) => (
          <li key={`${key}-${j}`} value={node.ordered ? node.itemValues?.[j] : undefined}>
            {renderNodes(item, `${key}-${j}-`, own, links)}
          </li>
        ));
        return node.ordered ? (
          <ol className="msg-list" data-compact={node.compact} start={node.start} type={node.letters} key={key}>{items}</ol>
        ) : (
          <ul className="msg-list" data-compact={node.compact} key={key}>{items}</ul>
        );
      }
      case "table":
        // The wrap scrolls a genuinely wide table INSIDE the letter instead of letting it push
        // the pane — the same rule the frame's column obeys. Spans are the bounded ints the
        // walker parsed; a span of 1 is simply omitted.
        return (
          <div className="msg-table-wrap" key={key}>
            <table className="msg-table">
              <tbody>
                {node.rows.map((row, r) => (
                  <tr key={`${key}-${r}`}>
                    {row.cells.map((cell, c) => {
                      const Cell = cell.header ? "th" : "td";
                      return (
                        <Cell
                          key={`${key}-${r}-${c}`}
                          colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                          rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                        >
                          {renderNodes(cell.children, `${key}-${r}-${c}-`, own, links)}
                        </Cell>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

/** The plain-text parse of one stretch of a body: lines, blocks, the quote tree. */
function parsePlain(text: string): BodyNode[] {
  return toTree(toBlocks(text.replace(/\r\n?/g, "\n").split("\n").map(classifyLine)));
}

/**
 * One page of a long body. Memoised on its own text, so a further page parses and lays out alone;
 * it reports its own links, as a surface of its own, once it is drawn. It asks with the same two
 * functions the whole body was given — a page is a surface of the letter, not of its own.
 */
const BodyPage = memo(function BodyPage({ text, index, compact, askPage, askHref, onMount }: {
  text: string; index: number; compact?: boolean; askPage?: (url: string) => string; askHref?: (url: string) => string;
  onMount?: (node: HTMLDivElement | null, index: number) => void;
  // Read only by memo: a page redraws when the words change, titles and all. COPY supplies the text.
  locale: string;
}) {
  const links: DrawnLinks = { hrefs: [], asks: [], compact, contacts: byTouch(), askPage, askHref };
  const drawn = renderNodes(parsePlain(text), `p${index}-`, NO_OWN_IMAGES, links);
  const holder = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => { onMount?.(holder.current, index); }, [index, onMount]);
  return <div className="msg-page" ref={holder} tabIndex={-1}>{drawn}<RenderedLinks hrefs={links.hrefs} asks={links.asks} /></div>;
});

/**
 * A plain stretch past one page ({@link BODY_PAGE_CHARS}, or its lines), drawn a page at a time with
 * a press for the next. The history fold runs BEFORE paging: what is paged is one part of it. The
 * shown count keys on the text, like the fold, so it never carries over to the next message.
 * `ownEnd`: this stretch ends the message's own words (exactly one end marker per body).
 */
function PagedBody({ text, ownEnd = true, compact, askPage, askHref }: {
  text: string; ownEnd?: boolean; compact?: boolean; askPage?: (url: string) => string; askHref?: (url: string) => string;
}) {
  const [shown, setShown] = useState<{ text: string; pages: number }>({ text, pages: 1 });
  const pages = shown.text === text ? shown.pages : 1;
  const ends = pageEnds(text, pages);
  const end = ends[ends.length - 1] ?? 0;
  const pending = useRef<{ index: number; button: HTMLButtonElement } | null>(null);
  useLayoutEffect(() => { pending.current = null; }, [text]);
  const onMount = useCallback((node: HTMLDivElement | null, index: number) => {
    const want = pending.current;
    if (!want || want.index !== index) return;
    pending.current = null;
    const doc = want.button.ownerDocument;
    const active = doc.activeElement;
    // Follow the press only when it took focus with it: the button still holds it, or focus fell to body.
    if (active === want.button || active === doc.body || active == null) node?.focus({ preventScroll: true });
  }, []);
  return (
    <>
      {ends.map((e, i) => (
        <BodyPage key={i} index={i} compact={compact} text={text.slice(i === 0 ? 0 : ends[i - 1]!, e)} askPage={askPage} askHref={askHref} onMount={onMount} locale={bodyFormatLocale()} />
      ))}
      {ownEnd ? <OwnEnd /> : null}
      {end < text.length ? (
        <button
          type="button"
          className="msg-page-more"
          onClick={(event) => {
            const button = event.currentTarget;
            if (button.ownerDocument.activeElement === button) pending.current = { index: pages, button };
            setShown({ text, pages: pages + 1 });
          }}
        >
          {COPY.more(String(Math.floor((end / text.length) * 100)))}
        </button>
      ) : null}
    </>
  );
}

/**
 * WHERE THE MESSAGE'S OWN WORDS END — a zero-size mark the reader's read rule takes as the body's
 * end (`reader-seen.ts`: a body shorter than its first three lines is its own top): above the
 * toggle where history is folded, after the last shown page of a long body, else at the end.
 */
export function OwnEnd() {
  return <span data-own-end="" aria-hidden="true" className="own-end" />;
}

/**
 * THE ONE CONTROL OVER A FOLDED HISTORY, on every surface that renders one (this file and the
 * framed body in `MessageBody`). A real button: Enter and Space come with the element, and it keeps
 * its place in the tree when the history mounts after it, so focus stays on it. `aria-controls`
 * names the region: it stays in the tree while the history is folded, hidden and empty.
 */
export function HistoryToggle({ open, controls, onToggle }: { open: boolean; controls: string; onToggle: () => void }) {
  return (
    <LetterHistoryHandle
      label={open ? COPY.hide : COPY.show}
      open={open}
      controls={controls}
      onPress={onToggle}
    />
  );
}

/** `MessageBody`'s reading of a prose html part's history: the walk of each side of the cut. */
export interface RichFold {
  envelope?: true;
  at: QuotedAt;
  before: BodyNode[];
  history: BodyNode[];
  after: BodyNode[];
}

/** One stretch of the text part: its nodes, or its pages when it is longer than one. */
function plainPart(text: string, key: string, links: DrawnLinks, ownEnd: boolean): ReactNode {
  if (pageEnd(text, 0) < text.length)
    return <PagedBody key={key} compact={links.compact} text={text} ownEnd={ownEnd} askPage={links.askPage} askHref={links.askHref} />;
  return (
    <Fragment key={key}>
      {renderNodes(parsePlain(text), key, NO_OWN_IMAGES, links)}
      {ownEnd ? <OwnEnd /> : null}
    </Fragment>
  );
}

/**
 * `rich` is the walker's output for a prose-classified html part — `MessageBody` is the only caller
 * that passes it, and `richHistory` with it when its html reading found a history. `rich` alone
 * renders whole: the html said there is no history. Neither: the text part renders, folded by
 * {@link quotedHistoryOfText}. `ownImages`: the message's own embedded-picture URLs, the only
 * `blob:` srcs {@link inlineImageAdmitted} draws. `foldKey` names the message for the open state
 * (the text otherwise). `htmlFold`: the message's html part's own reading of its history — the
 * text part folds only where it folds; absent when there is no html part. `subject`: the message's,
 * whose forward prefix keeps the forwarded message open.
 */
export function BodyText({ text, rich, richHistory, ownImages = NO_OWN_IMAGES, foldKey, htmlFold, subject, envelope, onOpenEnvelope, askPage, askHref }: {
  text: string;
  rich?: BodyNode[] | null;
  richHistory?: RichFold | null;
  ownImages?: ReadonlySet<string>;
  foldKey?: string;
  htmlFold?: QuotedVerdict;
  subject?: string | null;
  envelope?: QuotedHint["envelope"];
  onOpenEnvelope?: () => void;
  /** The ask page a marked link of `rich` opens instead of its address; absent where the shell asks. */
  askPage?: (url: string) => string;
  askHref?: (url: string) => string;
}) {
  /**
   * The fold's state keys on the MESSAGE, not on the component instance: `open` is only true while
   * the message it was opened for is the one on screen. The pane reuses one mounted `BodyText` as
   * the reader moves between messages, and a plain `useState(false)` would carry one mail's
   * expansion onto the next — history the reader never asked for, on a message they have not read.
   */
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const region = useId();
  const body = text ?? "";
  const key = foldKey ?? body;
  const useRich = rich != null && rich.length > 0;
  // CRLF is what an IMAP body actually carries; the detector and the parts read the same lines.
  // A body past the detector's budget is never read by it, so its lines are never prepared.
  const detectQuotes = !useRich && body.length <= QUOTED_HISTORY_LIMITS.chars;
  const lines = useMemo(() => (detectQuotes ? body.replace(/\r\n?/g, "\n").split("\n") : []), [detectQuotes, body]);
  const range = useMemo(
    () => (detectQuotes ? quotedHistoryOfText(lines, { html: htmlFold, subject, envelope }) : null),
    [detectQuotes, lines, htmlFold, subject, envelope],
  );
  const open = openedFor === key;
  // Every href drawn below, reported as on screen (`rendered-links.ts`): a folded history draws
  // nothing, so it reports nothing until it is open.
  const links: DrawnLinks = { hrefs: [], asks: [], compact: htmlFold !== undefined, contacts: byTouch(), askPage, askHref };
  const toggle = (
    <HistoryToggle key="t" open={open} controls={region} onToggle={(richHistory ?? range)?.envelope && onOpenEnvelope ? onOpenEnvelope : () => setOpenedFor(open ? null : key)} />
  );
  // The region stays in the tree folded — hidden and empty — so the button's aria-controls always
  // names an element, and opening and folding fill and empty that one element.
  const shown = (children: ReactNode): ReactNode =>
    open
      ? <div key="h" id={region} className="msg-history">{children}</div>
      : <div key="h" id={region} hidden />;

  if (useRich && richHistory) {
    const before = renderNodes(richHistory.before, "b", ownImages, links);
    const history = open ? renderNodes(richHistory.history, "h", ownImages, links) : null;
    const after = renderNodes(richHistory.after, "a", ownImages, links);
    return richHistory.at === "leading" ? (
      <>{before}{toggle}{shown(history)}{after}<OwnEnd /><RenderedLinks hrefs={links.hrefs} asks={links.asks} /></>
    ) : (
      <>{before}<OwnEnd />{toggle}{shown(history)}{after}<RenderedLinks hrefs={links.hrefs} asks={links.asks} /></>
    );
  }
  if (useRich) {
    return <>{renderNodes(rich, "b", ownImages, links)}<OwnEnd /><RenderedLinks hrefs={links.hrefs} asks={links.asks} /></>;
  }
  if (range === null) {
    if (pageEnd(body, 0) < body.length) return <PagedBody text={body} compact={links.compact} askPage={askPage} askHref={askHref} />;
    return <>{renderNodes(parsePlain(body), "b", NO_OWN_IMAGES, links)}<OwnEnd /><RenderedLinks hrefs={links.hrefs} asks={links.asks} /></>;
  }
  const part = (from: number, to: number): string => lines.slice(from, to).join("\n");
  const leading = range.at === "leading";
  const before = part(0, range.start);
  const after = part(range.end, lines.length);
  const history = open ? plainPart(part(range.start, range.end), "h", links, false) : null;
  return leading ? (
    <>
      {before.trim() ? plainPart(before, "b", links, false) : null}
      {toggle}
      {shown(history)}
      {plainPart(after, "a", links, true)}
      <RenderedLinks hrefs={links.hrefs} asks={links.asks} />
    </>
  ) : (
    <>
      {plainPart(before, "b", links, true)}
      {toggle}
      {shown(history)}
      {after.trim() ? plainPart(after, "a", links, false) : null}
      <RenderedLinks hrefs={links.hrefs} asks={links.asks} />
    </>
  );
}
