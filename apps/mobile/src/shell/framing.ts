/**
 * HOW A LARGE MESSAGE CROSSES THE BRIDGE: its text in pieces of at most {@link PIECE_BYTES}, then a
 * head naming how many there were; the receiver joins them and parses the whole once. Both sides use
 * this: the page for what it sends and what it receives, the app's native side for what it sends.
 * (The native module joins what the page sends before anything reads it.)
 */
import type { Joined, Piece } from "./bridge-kinds";

/** The text limit of one bridge frame, in UTF-16 code units: where {@link framesOf} cuts. */
export const PIECE_BYTES = 256 * 1024;

/** The time native gives a page to answer an ask. */
export const ASK_DEADLINE_MS = 700;

/** The texts to post for one message, in order: the message itself, or its pieces and their head. */
export function framesOf(text: string, id: number, epoch: string): string[] {
  if (text.length <= PIECE_BYTES) return [text];
  const out: string[] = [];
  let seq = 0;
  for (let at = 0; at < text.length;) {
    let end = Math.min(at + PIECE_BYTES, text.length);
    // Never between the two halves of a pair: a lone half is no character, and a native parser refuses it.
    if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
    const piece: Piece = { id, epoch, kind: "piece", seq: seq++, chunk: text.slice(at, end) };
    out.push(JSON.stringify(piece));
    at = end;
  }
  const head: Joined = { id, epoch, kind: "joined", count: seq };
  out.push(JSON.stringify(head));
  return out;
}

/**
 * Joins pieces back into the message they were cut from. A piece of another epoch, a gap in the
 * order, or a head whose count does not match drops what was gathered: nothing half-joined is ever
 * parsed. Bounded in UTF-8 bytes and in pieces, as the native joiners are: a piece over {@link PIECE_MAX_BYTES}
 * drops its message, so does a message that grows past {@link JOINED_MAX} or {@link PIECES_MAX} pieces, a new
 * message past {@link GATHERING_MAX} open ones is dropped, and so is a piece that would take all open messages
 * together past {@link GATHERED_TOTAL_MAX}.
 */
export class Joiner {
  private readonly gathering = new Map<number, { next: number; parts: string[]; size: number }>();

  constructor(private readonly epoch: string, private readonly onDropped: () => void = () => {}) {}

  /** Forgets what was gathered for one id: that request ended, and its pieces will never be joined. */
  forget(id: number): void {
    this.gathering.delete(id);
  }

  /** A parsed frame in; the whole text out when a head completes it, else null. */
  take(frame: { kind?: unknown; id?: unknown; epoch?: unknown; seq?: unknown; chunk?: unknown; count?: unknown }): string | null {
    if (frame.epoch !== this.epoch || typeof frame.id !== "number") return this.drop(null);
    const id = frame.id;
    if (frame.kind === "piece") {
      const open = this.gathering.get(id);
      if (open === undefined && this.gathering.size >= GATHERING_MAX) return this.drop(null);
      const g = open ?? { next: 0, parts: [], size: 0 };
      const bytes = typeof frame.chunk === "string" ? pieceBytes(frame.chunk) : null;
      if (frame.seq !== g.next || typeof frame.chunk !== "string" || bytes === null || g.next >= PIECES_MAX ||
        g.size + bytes > JOINED_MAX || this.gatheredTotal() + bytes > GATHERED_TOTAL_MAX) {
        return this.drop(open === undefined ? null : id);
      }
      g.parts.push(frame.chunk);
      g.next += 1;
      g.size += bytes;
      this.gathering.set(id, g);
      return null;
    }
    if (frame.kind === "joined") {
      const g = this.gathering.get(id);
      this.gathering.delete(id);
      if (!g || frame.count !== g.next) return this.drop(null);
      return g.parts.join("");
    }
    return null;
  }

  private gatheredTotal(): number {
    let total = 0;
    for (const g of this.gathering.values()) total += g.size;
    return total;
  }

  private drop(id: number | null): null {
    if (id !== null) this.gathering.delete(id);
    this.onDropped();
    return null;
  }
}

/*
 * THE JOINERS' BOUNDS, in UTF-8 bytes and in pieces. The native joiners (`ShellView.kt`, `ShellView.swift`) hold
 * the same values and count the same way, so a message one side drops is dropped by every side.
 */
/** The largest message joined back, in UTF-8 bytes. */
export const JOINED_MAX = 96 * 1024 * 1024;
/** The largest piece, in UTF-8 bytes: a cut of {@link PIECE_BYTES} code units encodes to at most three bytes each. */
export const PIECE_MAX_BYTES = 3 * PIECE_BYTES;
/**
 * The most pieces one message is cut into: a message within {@link JOINED_MAX} bytes has at most as many code units,
 * and every piece but the last holds at least `PIECE_BYTES - 1` of them (one less where a pair would be cut).
 */
export const PIECES_MAX = JOINED_MAX / PIECE_BYTES + 1;
/** The most messages gathered at once. */
export const GATHERING_MAX = 8;
/** The most UTF-8 bytes held over every message gathered at once. */
export const GATHERED_TOTAL_MAX = 128 * 1024 * 1024;

function isHighSurrogate(unit: number): boolean {
  return unit >= 0xd800 && unit <= 0xdbff;
}

/**
 * The UTF-8 size of a piece, as `TextEncoder` would write it (a lone half of a pair as the three bytes of its
 * replacement), or null past {@link PIECE_MAX_BYTES}. Counted without encoding: no copy of the piece is made.
 */
export function pieceBytes(chunk: string): number | null {
  if (chunk.length > PIECE_MAX_BYTES) return null;
  if (!/[^\x00-\x7f]/.test(chunk)) return chunk.length;
  let bytes = 0;
  for (let i = 0; i < chunk.length; i += 1) {
    const u = chunk.charCodeAt(i);
    if (u < 0x80) bytes += 1;
    else if (u < 0x800) bytes += 2;
    else if (isHighSurrogate(u) && i + 1 < chunk.length && (chunk.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes > PIECE_MAX_BYTES ? null : bytes;
}
