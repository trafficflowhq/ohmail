import { MailParser, type AddressObject, type ParsedMail } from "mailparser";
import { readText, type Decode } from "./mime-reading.js";

/**
 * How long a parse may go WITHOUT PROGRESS before it is refused: the splitter reading a line or the
 * parser finishing a chunk is progress. It counts looks the loop actually took, so a loaded machine
 * (a loop held elsewhere fires one late look) never refuses a busy parse, only one that STOPPED.
 * A synchronous computation is one look too, which is `MAX_HTML_TO_TEXT_CHARS`'s job.
 */
export const MIME_PARSE_DEADLINE_MS = 30_000;

/** Wall time for the whole operation, both parses included, so a parse always settles. */
export const MIME_PARSE_CEILING_MS = 10 * 60_000;

const LOOKS = 30;

/** The budget ran out before the parse settled. `MimeParseError` reads it as `parse_timeout`. */
export class ParseDeadlineExceeded extends Error {
  readonly name = "ParseDeadlineExceeded";
  constructor(readonly ms: number) {
    super(`the parse did not settle within its ${ms} ms bound`);
  }
}

/**
 * One budget for a whole operation, shared by every parse inside it: a budget per parse would let
 * the fallback re-parse start a second ceiling. Each parse subscribes while it runs; on expiry
 * every live subscriber is told once, with the bound that fired, and `clear` stops both timers.
 */
export interface ParseBudget {
  readonly ms: number;
  onExpire(fn: (ms: number) => void): () => void;
  progress(): void;
  clear(): void;
}

const unref = (t: unknown): void => { (t as { unref?: () => void }).unref?.(); };

// setTimeout and clearTimeout only: the phone's engine runs on Hermes (no `refresh()`, no clock reads).
export function startParseBudget(
  ms: number = MIME_PARSE_DEADLINE_MS,
  ceilingMs: number = MIME_PARSE_CEILING_MS,
): ParseBudget {
  const waiting = new Set<(ms: number) => void>();
  let expiredBy: number | null = null;
  let looks = 0;
  let lastProgress = 0;
  let look: ReturnType<typeof setTimeout> | undefined;
  let ceiling: ReturnType<typeof setTimeout> | undefined;
  const expire = (bound: number): void => {
    if (expiredBy !== null) return;
    expiredBy = bound;
    clearTimeout(look);
    clearTimeout(ceiling);
    for (const fn of [...waiting]) fn(bound);
    waiting.clear();
  };
  const next = (): void => {
    look = setTimeout(() => {
      looks++;
      if (looks - lastProgress >= LOOKS) expire(ms);
      else next();
    }, ms / LOOKS);
    unref(look);
  };
  next();
  ceiling = setTimeout(() => expire(ceilingMs), ceilingMs);
  unref(ceiling);
  return {
    ms,
    onExpire(fn) {
      if (expiredBy !== null) { fn(expiredBy); return () => {}; }
      waiting.add(fn);
      return () => { waiting.delete(fn); };
    },
    progress() { lastProgress = looks; },
    clear() { clearTimeout(look); clearTimeout(ceiling); waiting.clear(); },
  };
}

/** The splitter's node: one part of the source as its lines are read. */
interface SourceNode {
  multipart: string | false;
  encoding: string | false;
  parentNode: SourceNode | false;
  childPartNumbers: number;
  getDecoder?: () => Emitting;
  _boundary: Buffer | false;
  _parentBoundaryOwner: SourceNode | false;
}
interface Splitter {
  node: SourceNode;
  processLine: (...args: unknown[]) => unknown;
  checkBoundary: (line: Buffer) => number | false;
}
/** mailparser's node of the finished tree. */
interface TextNode {
  node: SourceNode;
  contentType?: string | false;
  textContent?: string;
  children: TextNode[];
  /** The label the part declared, or none: the parser reads it as UTF-8. */
  charset?: string;
  isAttachment?: boolean;
  /** Its place in the parse's node order — the same place in every parse of the same source. */
  ordinal: number;
}
/** The parser's own libmime: the one decoder of charsets this module may use. */
interface Words {
  decodeWord(charset: string, encoding: string, text: string): string;
}
/** The parser's own decoder: what it rejects as an unsupported label is the only proof of one. */
interface Decoding {
  decodeStream(label: string): { destroy?: () => void };
}
interface ParserInternals {
  readData(): unknown;
  processChunk(data: unknown, done: (err?: unknown) => void): unknown;
  createNode(node: SourceNode): TextNode;
  getTextContent(): unknown;
  hasFailed: boolean;
  hasText: boolean;
  hasHtml: boolean;
  tree: TextNode | false;
  splitter: Splitter;
  libmime: Words;
  decoder: Decoding;
}
const base = MailParser.prototype as unknown as ParserInternals;
const baseReadData = base.readData;
const GUARDED = Symbol("parse-guarded");
type Emitting = {
  emit: (...args: unknown[]) => unknown;
  pipe?: (dest: unknown, ...rest: unknown[]) => unknown;
  [GUARDED]?: true;
};

/** One text leaf whose decoded text asked for a second look at its bytes. */
export interface SuspectLeaf {
  /** Its place in the parse's node order, so the second parse finds the same leaf. */
  ordinal: number;
  contentType: "text/plain" | "text/html";
  /** The label the part carried, or none: the parser's UTF-8 default. */
  label: string | undefined;
  /** The text the first reading showed for it, gaps and all. */
  firstText: string;
}

/** What a finished parse says of the letter beside its words. */
export interface ParseSigns {
  /** It did not arrive whole, or some of its text cannot be read. */
  damaged: boolean;
  /** A multipart that opened no part holds the letter's own bytes: a second parse may read them. */
  recoverable: boolean;
  /** Text leaves whose own decoded text holds replacement signs: a request to verify bytes, never proof. */
  suspects: SuspectLeaf[];
  /** A verified second reading replaced what the first reading showed for a suspect leaf. */
  improved: boolean;
  /** Some of the letter's text cannot be read, and no second reading brought it back. */
  unreadable: boolean;
}

/** Read by the parser alone: shift states, wide units and the one decoder that is not a charset table. */
const WIDE_LABEL = /jis|2022|utf-?(?:7|16|32)|ucs|binary/i;

/** How much of a multipart without parts is kept as its text: past a long letter it is files, not text. */
const LOOSE_TEXT_MAX_BYTES = 256 * 1024;

/**
 * An html text that stops inside a tag's attribute, read one character at a time. A `>` inside a
 * value (a title quoting a greater-than sign) no longer hides the missing end: each `=` assignment
 * is read to its own delimiter and skipped whole, so only a `>` outside any value ends the tag, and
 * a delimiter that never comes closes the letter damaged.
 */
function cutTag(tail: string): boolean {
  if (!/^<[a-z][\w:-]*\s/i.test(tail)) return false;
  let at = 0;
  while (at < tail.length) {
    const ch = tail.charAt(at);
    if (ch === ">") return false;
    if (ch !== "=") {
      at++;
      continue;
    }
    let start = at + 1;
    while (start < tail.length && /\s/.test(tail.charAt(start))) start++;
    const quote = tail.charAt(start);
    if (quote !== "'" && quote !== '"') {
      at = start;
      continue;
    }
    const end = tail.indexOf(quote, start + 1);
    if (end === -1) return true;
    at = end + 1;
  }
  return false;
}

/** What a mail program puts above the parts for a reader that shows none. */
const USUAL_SENTENCE = /^this is a (multi-?part|cryptographically signed) message in mime format\.?$/i;

/** The same sentence spelled out whole, one mail program writes it exactly so. */
const PLAIN_SENTENCE = "This is a MIME encoded message.";

/** A file's opening bytes, in base64 or plain: text that starts with one is a file, not words. */
const FILE_START = /^(?:JVBERi0|UEsDB|iVBORw0KGgo|\/9j\/|R\x30lGOD|%PDF-|PK\x03)/;

/**
 * What of the kept bytes reads as the letter's own words. The declared boundary's own opening and
 * closing lines and the sentence mail programs put above the parts stand out; a part's header, an
 * html tag, a base64 line, a control character, a file's opening bytes or too many gaps leave the
 * letter as its first reading — `any` still says that something stood there. Consecutive
 * replacement characters are ONE character in both numbers — a reader sees one broken place, not
 * one gap per byte, and the solid count does not let a run of gaps outweigh itself.
 */
function looseWords(kept: Buffer, declared: string | undefined): { words: string; any: boolean } {
  const opening = declared === undefined ? undefined : `--${declared}`;
  const closing = declared === undefined ? undefined : `--${declared}--`;
  const rest = kept
    .toString("utf8")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((line) => line !== opening && line !== closing && !USUAL_SENTENCE.test(line.trim()))
    .join("\n")
    .trim();
  const any = rest !== "";
  const gaps = rest.match(/\ufffd+/g)?.length ?? 0;
  const solid = rest.replace(/\ufffd+/g, "\ufffd").replace(/\s/g, "").length;
  const unreadable =
    /^content-[a-z-]+[ \t]*:/im.test(rest)
    || /<\/?[a-z][a-z0-9]*(?=[\s>/])/i.test(rest)
    || /^[a-z0-9+\/]{60,}={0,2}$/im.test(rest)
    || /[\x00-\x08\x0b-\x1f\x7f]/.test(rest)
    || FILE_START.test(rest)
    || gaps * 10 > solid;
  return { words: unreadable ? "" : rest, any };
}

/** How many delimiter lines one source may offer to a second parse before the answer is withheld. */
const BOUNDARIES_MAX = 100;

/** A part's first header under its opening line, or a MIME-Version line opening it. */
const PART_HEADER = /^content-[a-z-]+[ \t]*:/i;

/** A MIME-Version line opening a part: its value, with any folded lines under the colon. */
const VERSION_LINE = /^mime-version[ \t]*:[ \t]*([^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*)/i;

/** Whether a window opens a part on a version line reading plain 1.0 once at most one
 * parenthesized comment per edge falls away — a scan counts its parens, nested ones included, a
 * backslash inside a comment quoting the next character — and a content- header stands under it. */
function versionFirst(window: string): boolean {
  const line = VERSION_LINE.exec(window);
  if (line === null) return false;
  const value = line[1].replace(/\r?\n[ \t]+/g, " ").trim();
  const readsPlain = (quoted: boolean): boolean => {
    let depth = 0;
    let rest = "";
    for (let at = 0; at < value.length; at++) {
      const c = value.charAt(at);
      // Inside a comment a backslash quotes its following character; outside it is plain text.
      if (quoted && c === "\\" && depth > 0) { at++; continue; }
      if (c === "(") depth++;
      else if (c === ")") {
        if (depth === 0) return false;
        // One space stands for each comment that falls away, so digits never join across it.
        if (--depth === 0) rest += " ";
      } else if (depth === 0) rest += c;
    }
    // A paren that never closes leaves the reading unknown.
    return depth === 0 && rest.trim() === "1.0";
  };
  // The literal scan first, so malformed but recoverable old input keeps its reading; the quoting
  // scan only when it fails and a backslash occurs.
  const plain = readsPlain(false) || (value.includes("\\") && readsPlain(true));
  return plain && PART_HEADER.test(window.slice(line[0].length).replace(/^\r?\n/, ""));
}

/**
 * The one delimiter a second parse may read by, or undefined: the letter's body begins with it, a
 * content- header under it, no other token opens a part, and nothing but white space follows the
 * first line that closes it. Anything else, words of its own before, between or after, a second
 * token, a letter that stops early or a scan past its limit, keeps the first reading: half a message
 * shown as the whole is worse than none. Lines are taken exactly, as the splitter takes them.
 */
export function boundaryHintsOf(source: Buffer): string | undefined {
  const wire = source.toString("latin1");
  const top = /\r?\n\r?\n/.exec(wire);
  if (top === null) return undefined;
  let token: string | undefined;
  let scanned = 0;
  for (let at = top.index + top[0].length; at < wire.length; ) {
    const feed = wire.indexOf("\n", at);
    const next = feed < 0 ? wire.length : feed + 1;
    const line = wire.slice(at, feed < 0 ? next : feed).replace(/\r$/, "");
    at = next;
    if (token !== undefined && line === `--${token}--`) return wire.slice(at).trim() === "" ? token : undefined;
    const tight = line.startsWith("--") && line.length <= 202 && !/\s/.test(line) && line.length > 2;
    // A token may hold a space: that opening line is allowed, any other white space is not.
    const roomy = line.startsWith("--") && line.length <= 202 && line.length > 2
      && /\S/.test(line.charAt(2)) && /\S/.test(line.slice(-1)) && !/\s/.test(line.replace(/ /g, ""));
    const opens = tight || (roomy && (token === undefined || token.includes(" ")));
    if (opens && ++scanned > BOUNDARIES_MAX) return undefined;
    // The next lines alone are asked: a header's name is never longer.
    const named = opens && (PART_HEADER.test(wire.slice(at, at + 200)) || (token === undefined && versionFirst(wire.slice(at, at + 200))));
    if (token === undefined) {
      if (named) token = line.slice(2);
      else if (line.trim() !== "" && line.trim() !== PLAIN_SENTENCE && !USUAL_SENTENCE.test(line.trim()))
        return undefined;
    } else if (named && line.slice(2) !== token) return undefined;
  }
  return undefined;
}

/**
 * mailparser runs its work in callbacks with no caller to land in: the splitter's lines from
 * `setImmediate`, `readData` from the splitter's `readable` event and from `setImmediate`, a text
 * part's content-stream listeners, the charset and flowed decoders piped from it, an attachment's stream. A throw in any of them escaped as an
 * uncaught exception, which exits the worker and the desktop engine. Each of those emitters is
 * guarded at its `emit` (decoders when created, pipe targets when piped), and every throw leaves by
 * {@link refuse}: the parser's own `error`, which the parse turns into a rejection.
 */
class SettlingMailParser extends MailParser {
  progress: () => void = () => {};
  readonly signs: ParseSigns = { damaged: false, recoverable: false, suspects: [], improved: false, unreadable: false };
  /** The one delimiter the source offers, set by {@link parseBounded} for the second parse alone. */
  recoveryBoundary: string | undefined;
  private readonly recovering: boolean;
  private readonly keepLoose: boolean;
  /** The leaves the second reading was asked about, by their place in the node order. */
  private readonly selection: Map<number, SuspectLeaf> | undefined;
  private readonly inner = this as unknown as ParserInternals;
  private nextOrdinal = 0;
  private readonly closedParts = new Set<SourceNode | false>();
  /** What stood in a multipart that opened no part: the letter's own words, counted before kept. */
  private readonly loose = new Map<SourceNode, Buffer[]>();
  /** The same in a letter too large for a second parse: that something stood there, and no bytes. */
  private readonly looseUnkept = new Set<SourceNode>();
  private looseBytes = 0;
  private looseOverflow = false;
  /** What the kept bytes left when read as words: the candidate check reads this answer and decodes nothing twice. */
  private looseRead: { words: string; any: boolean } | undefined;
  /** Parts whose base64 ended between two whole groups, and by how many characters. */
  private readonly shortBase64 = new Map<SourceNode, number>();
  /** The original libmime method, bound: it reads a part's bytes under a label, and is never replaced. */
  private decodeAs: Decode = (bytes) => bytes.toString("utf8");

  constructor(options: BoundedParseOptions) {
    super(options);
    this.recovering = options.structuralRecovery === true;
    this.keepLoose = options.withinRecoverySize !== false;
    this.selection = options.charsetRecovery === undefined
      ? undefined
      : new Map(options.charsetRecovery.map((leaf) => [leaf.ordinal, leaf]));
    if (this.selection !== undefined) {
      const words = this.inner.libmime;
      const decodeWord = words.decodeWord;
      this.decodeAs = (bytes, charset) => decodeWord.call(words, charset, "B", bytes.toString("base64"));
    }
    // The splitter reads lines for up to 16 KB of input per turn and emits nothing while it does.
    const splitter = (this as unknown as { splitter?: Splitter }).splitter;
    const processLine = splitter?.processLine;
    if (splitter && typeof processLine === "function") {
      splitter.processLine = (...args: unknown[]): unknown => {
        try { this.progress(); } catch { /* progress never fails a line */ }
        try { return processLine.apply(splitter, args); } catch (err) { this.refuse(err); return undefined; }
      };
      const checkBoundary = splitter.checkBoundary;
      if (typeof checkBoundary === "function") {
        splitter.checkBoundary = (line: Buffer): number | false => {
          const { node } = splitter;
          let found = checkBoundary.call(splitter, line);
          if (!found && this.recovering && node.multipart && !node.parentNode && node.childPartNumbers === 0) {
            // Its header names no delimiter, or one that never comes: the one the source uses opens it.
            const token = line.toString("latin1").trim().slice(2);
            if (this.recoveryBoundary !== undefined && token === this.recoveryBoundary) {
              node._boundary = Buffer.from(token, "latin1");
              found = checkBoundary.call(splitter, line);
            }
          }
          if (found === 2) this.closedParts.add(node);
          if (found === 4) this.closedParts.add(node._parentBoundaryOwner);
          return found;
        };
      }
    }
  }

  // The one door: the first throw fails the parse, a later one finds it already failed.
  refuse(err: unknown): void {
    const self = this as unknown as ParserInternals;
    if (!self.hasFailed) {
      self.hasFailed = true;
      this.emit("error", err);
    }
  }

  guard(s: Emitting | null): void {
    if (!s || s[GUARDED]) return;
    s[GUARDED] = true;
    const { emit, pipe } = s;
    const parser = this;
    s.emit = function (...args: unknown[]): unknown {
      try {
        return emit.apply(this, args);
      } catch (err) {
        parser.refuse(err);
        return false;
      }
    };
    if (pipe) {
      s.pipe = function (dest: unknown, ...rest: unknown[]): unknown {
        parser.guard(dest as Emitting);
        return pipe.call(this, dest, ...rest);
      };
    }
  }

  readData(): unknown {
    try {
      return baseReadData.call(this);
    } catch (err) {
      this.refuse(err);
      return false;
    }
  }

  /** A multipart that opened no part and shows no text holds the letter's own words: a second parse may read them. */
  structuralCandidate(): boolean {
    const tree = this.inner.tree;
    const root = tree === false ? undefined : tree.node;
    if (!root?.multipart || root.childPartNumbers > 0) return false;
    if (this.inner.hasText || this.inner.hasHtml) return false;
    return this.looseBytes > 0 && !this.looseOverflow && this.looseRead?.any === true;
  }

  /** Whether the multipart around the last part read never closes. */
  private unclosed(): boolean {
    for (let n: SourceNode | false = this.inner.splitter.node; n; n = n.parentNode) {
      if (n._boundary && n.childPartNumbers > 0 && !this.closedParts.has(n)) return true;
    }
    return false;
  }

  /** The source stopped inside a part: its multipart never closes, and the last line or its base64 is not whole. */
  stoppedEarly(source: Buffer): boolean {
    return this.unclosed() && (source[source.length - 1] !== 0x0a || this.shortBase64.has(this.inner.splitter.node));
  }

  /** The same for one part's base64: without the padding it lacks it can still be whole. */
  private stoppedIn(node: SourceNode): boolean {
    return node === this.inner.splitter.node && this.shortBase64.has(node) && this.unclosed();
  }

  createNode(source: SourceNode): TextNode {
    const node = base.createNode.call(this, source);
    // Every node takes its place in the order, before any filtering: both parses of one source walk the same tree.
    node.ordinal = this.nextOrdinal++;
    if (this.selection?.has(node.ordinal) && node.isAttachment === false) {
      // This part's own bytes, unread, for the second reading alone; its siblings keep their decoder.
      node.charset = "binary";
    }
    return node;
  }

  getTextContent(): unknown {
    const { tree } = this.inner;
    const nodes: TextNode[] = tree ? [tree] : [];
    for (const node of nodes) nodes.push(...node.children);
    if (this.selection !== undefined) this.readBack(nodes, this.selection);
    for (const node of nodes) {
      const loose = node.children.length === 0 ? this.loose.get(node.node) : undefined;
      if (loose) {
        const declared = node.node._boundary;
        const { words, any } = looseWords(Buffer.concat(loose), declared ? declared.toString("latin1") : undefined);
        // What the bytes left as words: the candidate check reads this answer and decodes nothing twice.
        this.looseRead = { words, any };
        if (this.looseOverflow || any) {
          // Words that stood where no part opened: damaged whatever a second parse makes of them.
          this.signs.damaged = true;
          if (this.recovering && words !== "") {
            // The kept bytes as plain text: never a new reading of html, never a file's dump.
            node.textContent = words;
            node.contentType = "text/plain";
            this.inner.hasText = true;
          }
        }
        continue;
      }
      if (node.children.length === 0 && this.looseUnkept.has(node.node)) this.signs.damaged = true;
      if (!node.textContent) continue;
      if (this.selection === undefined && !this.recovering) this.recordLeaf(node);
      const end = node.textContent.slice(-2000).trimEnd();
      if (this.shortBase64.get(node.node) === 1
        || (node.contentType === "text/html" && cutTag(end.slice(end.lastIndexOf("<"))))) {
        this.signs.damaged = true;
      }
    }
    return (MailParser.prototype as unknown as ParserInternals).getTextContent.call(this);
  }

  /** The second reading: every selected leaf is verified against its first text, then read by its own bytes. */
  private readBack(nodes: TextNode[], selection: Map<number, SuspectLeaf>): void {
    const visited = new Set(nodes.map((n) => n.ordinal));
    // A selection an ordinal never reached means the two readings walked the tree differently: no leaf is repaired.
    const complete = [...selection.keys()].every((ordinal) => visited.has(ordinal));
    for (const node of nodes) {
      const leaf = selection.get(node.ordinal);
      if (leaf === undefined || node.textContent === undefined) continue;
      if (!complete) {
        node.textContent = leaf.firstText;
        continue;
      }
      const bytes = Buffer.from(node.textContent, "latin1");
      if (bytes.toString("utf8").replace(/\r?\n/g, "\n") !== leaf.firstText) {
        // The two readings disagree about this part: its first text stands, gaps and all.
        node.textContent = leaf.firstText;
        this.signs.unreadable = true;
        continue;
      }
      const read = readText(bytes, leaf.firstText, { contentType: leaf.contentType, label: leaf.label },
        { cut: this.stoppedIn(node.node), decode: this.decodeAs, supports: (label) => this.labelKnown(label) });
      node.textContent = read.text;
      if (read.improved) this.signs.improved = true;
      if (read.damaged) this.signs.unreadable = true;
    }
  }

  /** A text leaf whose decoded text holds replacement signs asks for a second look at its bytes — a request, never proof. */
  private recordLeaf(node: TextNode): void {
    if (node.isAttachment !== false) return;
    const type = node.contentType;
    if (type !== "text/plain" && type !== "text/html") return;
    const text = node.textContent;
    if (text === undefined || !text.includes("\ufffd")) return;
    const label = node.charset;
    if (!this.labelMayLie(label)) return;
    this.signs.suspects.push({ ordinal: node.ordinal, contentType: type, label, firstText: text });
  }

  /** Whether the parser's own decoder knows this label. A stream that comes back is disposed at once. */
  private labelKnown(label: string): boolean {
    try {
      this.inner.decoder.decodeStream(label).destroy?.();
      return true;
    } catch {
      return false;
    }
  }

  /** Whether a label can make the parser's default lie: none, the three it reads without a decoder, or one it does not know. */
  private labelMayLie(label: string | undefined): boolean {
    if (label === undefined || label === "") return true;
    const normalized = label.toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (normalized === "utf8" || normalized === "ascii" || normalized === "usascii") return true;
    if (WIDE_LABEL.test(label)) return false;
    return !this.labelKnown(label);
  }

  // Each part's decoder is guarded as it is made; the prototype is read per call so a seam on it holds.
  processChunk(data: unknown, done: (err?: unknown) => void): unknown {
    const node = data as SourceNode | null;
    const make = node?.getDecoder;
    if (make) node!.getDecoder = () => { const d = make.call(node); this.guard(d); this.watchBase64(node!, d); return d; };
    const { type, node: of, value } = (data ?? {}) as { type?: string; node?: SourceNode; value?: Buffer };
    // Every loose line is collected as it came: only the declared boundary's own lines and the
    // usual sentence stand out later, in looseWords — a sender's own "--dry-run" is theirs.
    if (type === "data" && of?.multipart && of.childPartNumbers === 0 && value !== undefined) {
      this.noteLoose(of, value);
    }
    // Progress on completion, not entry: a chunk that never completes is a stopped parse.
    const finished = (err?: unknown): void => { this.progress(); done(err); };
    return (MailParser.prototype as unknown as ParserInternals).processChunk.call(this, data, finished);
  }

  /** The kept bytes, counted before they are saved: past the keep, the letter is files, not text, and is let go. */
  private noteLoose(node: SourceNode, value: Buffer): void {
    if (!this.keepLoose) {
      // Too large for a second parse: keep no bytes, only the fact that something but white space stood there.
      if (value.toString("latin1").trim() !== "") this.looseUnkept.add(node);
      return;
    }
    this.looseBytes += value.length;
    const held = this.loose.get(node) ?? [];
    this.loose.set(node, held);
    if (this.looseOverflow) return;
    if (this.looseBytes > LOOSE_TEXT_MAX_BYTES) {
      this.looseOverflow = true;
      for (const list of this.loose.values()) list.length = 0;
      return;
    }
    held.push(value);
  }

  private watchBase64(node: SourceNode, decoder: Emitting): void {
    const d = decoder as { _curLine?: string; _flush?: (done: unknown) => void };
    const flush = d._flush;
    if (node.encoding !== "base64" || !flush) return;
    d._flush = (done) => {
      if (d._curLine && !d._curLine.includes("=")) this.shortBase64.set(node, d._curLine.length);
      flush.call(d, done);
    };
  }
}

/**
 * One address line as {@link MailParser} reads it in a letter: its own header step, on the line alone. It works on the
 * instance's settings and keeps no state, so one parser serves every line. `line` is text; the step wants its bytes.
 */
export function parseAddressLine(line: string): AddressObject["value"] {
  lineParser ??= new MailParser({}) as unknown as LineParser;
  const bytes = Buffer.from(`reply-to: ${line}`, "utf8").toString("latin1");
  const read = lineParser.processHeaders([{ key: "reply-to", line: bytes }]).get("reply-to");
  return (Array.isArray(read) ? read : [read]).flatMap((field) => field?.value ?? []);
}
interface LineParser {
  processHeaders(lines: readonly { key: string; line: string }[]): Map<string, AddressObject | AddressObject[] | undefined>;
}
let lineParser: LineParser | undefined;

/** The options this module's callers pass: cid links are always kept, so no image rewrite runs. */
export type BoundedParseOptions = {
  keepCidLinks: true;
  maxHtmlLengthToParse: number;
  skipHtmlToText?: boolean;
  /** Read the letter once more by what its delimiters say, for the empty multipart alone. */
  structuralRecovery?: boolean;
  /** Whether the source is small enough for a second parse to be worth keeping loose bytes for. */
  withinRecoverySize?: boolean;
  /** Read the leaves the first parse asked about by what their bytes say, for the holes alone. */
  charsetRecovery?: readonly SuspectLeaf[];
};

const HEADER_FIELDS = [
  "subject", "references", "date", "to", "from", "cc", "bcc", "message-id", "in-reply-to", "reply-to",
] as const;

/**
 * mailparser's `simpleParser`, over {@link SettlingMailParser}, settling exactly once: with the
 * mail, with the first error the parser or an attachment stream reports, or with
 * {@link ParseDeadlineExceeded} when the budget runs out. The parser is destroyed on every
 * refusal so nothing it scheduled can settle anything later.
 */
export function parseBounded(
  raw: Buffer | string,
  options: BoundedParseOptions,
  budget: ParseBudget,
): Promise<ParsedMail & { signs: ParseSigns }> {
  return new Promise((resolve, reject) => {
    const parser = new SettlingMailParser(options);
    parser.progress = () => budget.progress();
    const mail: Record<string, unknown> & { attachments: unknown[] } = { attachments: [] };
    let settled = false;
    let unsubscribe: () => void = () => {};
    const fail = (err: unknown): void => {
      if (settled) return;
      settled = true;
      unsubscribe();
      try { parser.destroy(); } catch { /* the refusal is already decided */ }
      reject(err);
    };
    unsubscribe = budget.onExpire((ms) => fail(new ParseDeadlineExceeded(ms)));
    if (settled) return;

    parser.on("error", fail);
    parser.on("headers", (headers) => {
      mail.headers = headers;
      mail.headerLines = (parser as unknown as { headerLines: unknown }).headerLines;
    });

    let reading = false;
    const reader = (): void => {
      reading = true;
      const data = parser.read() as null | (Record<string, unknown> & { type: string });
      if (data === null) { reading = false; return; }
      if (data.type === "text") {
        for (const key of ["text", "html", "textAsHtml"]) if (key in data) mail[key] = data[key];
        reader();
        return;
      }
      if (data.type === "attachment") {
        mail.attachments.push(data);
        const content = data.content as NodeJS.ReadableStream;
        parser.guard(content as unknown as Emitting);
        const chunks: Buffer[] = [];
        let length = 0;
        content.on("readable", () => {
          let chunk: Buffer | null;
          while ((chunk = content.read() as Buffer | null) !== null) { chunks.push(chunk); length += chunk.length; }
        });
        content.once("error", fail);
        content.on("end", () => {
          data.content = Buffer.concat(chunks, length);
          (data.release as () => void)();
          reader();
        });
        return;
      }
      reader();
    };
    parser.on("readable", () => { if (!reading) reader(); });

    parser.on("end", () => {
      if (settled) return;
      const headers = mail.headers as Map<string, unknown> | undefined;
      for (const key of HEADER_FIELDS) {
        if (headers?.has(key)) mail[key.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())] = headers.get(key);
      }
      settled = true;
      unsubscribe();
      if (parser.stoppedEarly(source)) parser.signs.damaged = true;
      if (parser.structuralCandidate()) parser.signs.recoverable = true;
      resolve({ ...mail, signs: parser.signs } as unknown as ParsedMail & { signs: ParseSigns });
    });

    const source = typeof raw === "string" ? Buffer.from(raw) : raw;
    if (options.structuralRecovery === true) parser.recoveryBoundary = boundaryHintsOf(source);
    try {
      parser.end(source);
    } catch (err) {
      // A synchronous throw from the first chunk is the same refusal, handed to the one settle.
      fail(err);
    }
  });
}
