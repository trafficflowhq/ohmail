/**
 * THE SANITIZED DOCUMENT, KEPT. `MessageBody` turns a message's html into the document its frame
 * loads — two tree counts, the sanitizer and the document build — and that work was redone for
 * every card on every switch into News or Receipts: sixty documents per press, most of a second on
 * a large mirror. A message's document is a pure function of the inputs below, so it is kept.
 *
 * SCOPED TO ONE ENGINE (`mailDocCacheFor`), never a module map keyed by message id: two engines
 * are two mailboxes, and an id is only unique inside one. A WeakMap on the engine, so a mailbox the
 * host let go of takes its documents with it; `forgetMailDocs` (sign-out, erasure) empties every
 * cache at once.
 *
 * THE KEY IS EVERY INPUT THAT CHANGES THE OUTPUT, and the consent-gated one in particular: the
 * document carries proxied picture addresses only when `proxied` (the reader's consent, the
 * account's auto mode, a source the frame's policy can state) — the `imageProxy` prop is present
 * whenever a proxy EXISTS, consent or not, and a key built on it would serve pictures after the
 * account went back to asking. A proxied document is served only while the window may still read
 * this account's bytes (`syncMayRead`, asked at every lookup, never remembered): a hit hands the
 * renderer addresses minted earlier, so the question `remote-images.ts` asks before minting is
 * asked again here. The html is held on the entry and compared whole — a replaced body is a miss,
 * and overwrites.
 */
import { letterBand, type LetterBreak, type OhmailEngine, type QuotedHint } from "@ohmail/client-engine";
import { syncMayRead } from "@ohmail/app-logic/session/sync-scheduler";
import { bodyFormatLocale } from "./words";

/** Entries kept per engine, least recently used first out. */
export const MAIL_DOC_ENTRIES_MAX = 24;
/** A fit holds only dimensions, so a shed card can outlive its sanitized document. */
const MAIL_DOC_FITS_MAX = 200;
/** Large sources keep their original HTML as well as the frame document. */
const LARGE_SOURCE_CHARS = 16 * 1024;
const LARGE_DOCS_MAX = 6;
/** Characters of kept documents per engine: the second bound, for a run of heavy newsletters. */
export const MAIL_DOC_CHARS_MAX = 1024 * 1024;

/** What decides a message's document — the memo's own dependencies, nothing else. */
export interface MailDocInputs {
  messageId: string;
  html: string;
  /** The consent-gated proxy is in use: `proxy !== null`, never the `imageProxy` prop. */
  proxied: boolean;
  imgSource: string | null;
  cidImages: ReadonlyMap<string, string> | undefined;
  loadPixels: boolean;
  hasText: boolean;
  darkWanted: boolean;
  /** The subject is a forward's: the history fold differs. */
  forward: boolean;
  envelope?: QuotedHint["envelope"];
  /** A marked link asks in a tab of its own, so it carries no `href` (`link-ask.ts`). */
  askInPage: boolean;
  reader?: boolean;
  fitDesign?: boolean;
  settledCids?: ReadonlySet<string>;
  /**
   * The frame's width: not in the key, because most letters read alike at every width. An entry holds the
   * width it was resolved at and the widths its sheets compared against; it serves a width in the same band.
   */
  frameWidth?: number;
}

interface MailPreviewInputs {
  messageId: string;
  html: string;
  locale: string;
  frameWidth?: never;
  proxied?: never;
}

type CacheInputs = MailDocInputs | MailPreviewInputs;

/** The width a document was resolved at, and the thresholds its sheets compared against. */
export interface MailDocMedia {
  width: number;
  breaks: readonly LetterBreak[];
}

/** A frame's fitted height, remembered for the next element that shows the same document. */
export interface MailDocFit {
  width: number;
  height: string;
}

interface Entry<T> {
  html: string;
  value: T;
  chars: number;
  sourceChars: number;
  largeLetter: boolean;
  media: MailDocMedia | undefined;
}

export interface MailDocCache<T> {
  /** The kept document for these inputs, or `undefined` (a miss, or a proxied one past the gate). */
  read(inputs: CacheInputs): { value: T } | undefined;
  write(inputs: CacheInputs, value: T, chars: number, media?: MailDocMedia): void;
  fitOf(frameKey: string): MailDocFit | undefined;
  setFit(frameKey: string, fit: MailDocFit): void;
  clear(): void;
  readonly size: number;
}

/** Map identities as numbers, held weakly — a key must not keep a picture map alive. */
const serials = new WeakMap<object, number>();
let nextSerial = 1;
function serialOf(o: object | undefined): number {
  if (!o) return 0;
  let n = serials.get(o);
  if (n === undefined) {
    n = nextSerial++;
    serials.set(o, n);
  }
  return n;
}

function keyOf(i: CacheInputs): string {
  if ("locale" in i) return JSON.stringify([i.messageId, i.locale]);
  return [
    "body",
    bodyFormatLocale(),
    i.messageId,
    i.proxied ? "p" : "-",
    i.imgSource ?? "",
    serialOf(i.cidImages),
    i.loadPixels ? "x" : "-",
    i.hasText ? "t" : "-",
    i.darkWanted ? "d" : "-",
    i.envelope ?? "-",
    i.forward ? "f" : "-",
    i.askInPage ? "a" : "-",
    i.reader ? "r" : "-",
    i.fitDesign ? "fit" : "-",
    serialOf(i.settledCids),
  ].join("\u0000");
}

/** A document can be reused anywhere its recorded media conditions have the same results. */
function fitsWidth(media: MailDocMedia | undefined, width: number | undefined): boolean {
  return media === undefined || width === undefined ||
    letterBand(width, media.breaks) === letterBand(media.width, media.breaks);
}

/** Bumped by {@link forgetMailDocs}; a cache from an older generation empties itself on use. */
let generation = 0;

class Cache<T> implements MailDocCache<T> {
  private entries = new Map<Entry<T>, string>();
  private byKey = new Map<string, Set<Entry<T>>>();
  private fits = new Map<string, MailDocFit>();
  private chars = 0;
  private gen = generation;

  constructor(private readonly engine: OhmailEngine) {}

  private fresh(): void {
    if (this.gen === generation) return;
    this.gen = generation;
    this.clear();
  }

  get size(): number {
    this.fresh();
    return this.entries.size;
  }

  read(inputs: CacheInputs): { value: T } | undefined {
    this.fresh();
    if (inputs.proxied && !syncMayRead(this.engine)) return undefined;
    const key = keyOf(inputs);
    let hit: Entry<T> | undefined;
    for (const entry of this.byKey.get(key) ?? []) {
      if (entry.html === inputs.html && fitsWidth(entry.media, inputs.frameWidth)) hit = entry;
    }
    if (hit === undefined) return undefined;
    this.entries.delete(hit);
    this.entries.set(hit, key);
    return { value: hit.value };
  }

  write(inputs: CacheInputs, value: T, chars: number, media?: MailDocMedia): void {
    this.fresh();
    if (inputs.proxied && !syncMayRead(this.engine)) return;
    const key = keyOf(inputs);
    const variants = this.byKey.get(key) ?? new Set<Entry<T>>();
    for (const entry of variants) {
      if (entry.html !== inputs.html || fitsWidth(entry.media, media?.width)) this.remove(entry, key);
    }
    // News and Receipts fit several cards at once. Count each layout and share its
    // source across widths. A changed source already removed all the old layouts.
    const card = "fitDesign" in inputs && inputs.fitDesign && !inputs.reader;
    const html = variants.values().next().value?.html ?? inputs.html;
    const sourceChars = card ? html.length : 0;
    if (chars + sourceChars > MAIL_DOC_CHARS_MAX) return;
    const largeLetter = !card && !("locale" in inputs) && html.length >= LARGE_SOURCE_CHARS;
    const entry = { html, value, chars, sourceChars, media, largeLetter };
    variants.add(entry);
    this.byKey.set(key, variants);
    this.entries.set(entry, key);
    this.chars += chars + (variants.size === 1 ? sourceChars : 0);
    if (largeLetter && this.entries.size > LARGE_DOCS_MAX) {
      const large = [...this.entries].filter(([doc]) => doc.largeLetter);
      if (large.length > LARGE_DOCS_MAX) this.remove(...large[0]!);
    }
    for (const [old, oldKey] of this.entries) {
      if (this.entries.size <= MAIL_DOC_ENTRIES_MAX && this.chars <= MAIL_DOC_CHARS_MAX) break;
      this.remove(old, oldKey);
    }
  }

  private remove(entry: Entry<T>, key: string): void {
    this.entries.delete(entry);
    this.chars -= entry.chars;
    const variants = this.byKey.get(key)!;
    variants.delete(entry);
    if (variants.size === 0) {
      this.chars -= entry.sourceChars;
      this.byKey.delete(key);
    }
  }

  fitOf(frameKey: string): MailDocFit | undefined {
    this.fresh();
    return this.fits.get(frameKey);
  }

  setFit(frameKey: string, fit: MailDocFit): void {
    this.fresh();
    this.fits.delete(frameKey);
    this.fits.set(frameKey, fit);
    if (this.fits.size > MAIL_DOC_FITS_MAX) {
      const oldest = this.fits.keys().next().value;
      if (oldest !== undefined) this.fits.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
    this.byKey.clear();
    this.fits.clear();
    this.chars = 0;
  }
}

const caches = new WeakMap<OhmailEngine, Cache<unknown>>();

/** This engine's documents — one cache per engine instance, made on first use. */
export function mailDocCacheFor<T>(engine: OhmailEngine): MailDocCache<T> {
  let c = caches.get(engine);
  if (!c) {
    c = new Cache<unknown>(engine);
    caches.set(engine, c);
  }
  return c as MailDocCache<T>;
}

/** Every engine's documents gone, at once: the browser is being handed back (`sign-out.ts`). */
export function forgetMailDocs(): void {
  generation += 1;
}

const previewCaches = new WeakMap<OhmailEngine, Cache<unknown>>();

/** A closed card keeps just its notice. A changed body or language gets its own notice. */
export function cachedMailPreview<T>(engine: OhmailEngine, inputs: MailPreviewInputs, make: () => T): T {
  let cache = previewCaches.get(engine);
  if (!cache) {
    cache = new Cache(engine);
    previewCaches.set(engine, cache);
  }
  const kept = cache.read(inputs);
  if (kept) return kept.value as T;
  const value = make();
  cache.write(inputs, value, inputs.html.length);
  return value;
}
