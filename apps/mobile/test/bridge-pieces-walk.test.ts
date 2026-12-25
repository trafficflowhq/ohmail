/**
 * TWO LARGE MESSAGES CROSS THE BRIDGE AT ONCE, their pieces interleaved on the wire. One
 * interrupted message must leave the other readable. Synthetic text only, parsed frames only,
 * fixed seeds: no device, no files, no clock.
 */
import { describe, expect, it } from "vitest";
import { framesOf, Joiner, PIECE_BYTES, pieceBytes } from "../src/shell/framing";

const EPOCH = "walk";
const ALPHABET = ["Ü", "中", "😀"];

/** The drawn sequence: from the seed onward, every draw sets s and picks by s % length. */
function drawsFromSeed(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}

/** A JSON string value: opening quote, PIECE_BYTES minus 2 ASCII letters, a pair, a drawn suffix. */
function buildText(next: () => number): string {
  const repeats = 16 + (next() % 16);
  let suffix = "";
  for (let i = 0; i < repeats; i += 1) suffix += ALPHABET[next() % ALPHABET.length];
  return `"${"a".repeat(PIECE_BYTES - 2)}😀${suffix}"`;
}

type Wire = { kind: string; id: number; epoch: string; seq: number; chunk?: string; count?: number };

function parse(wire: string): Wire {
  return JSON.parse(wire) as Wire;
}

/** Every frame of both messages, drawn out of order but kept in order per message. */
function interleaveSeedTurn(seed: number, turn: number): void {
  const next = drawsFromSeed(seed);
  const originals = new Map<number, string>();
  const remaining = new Map<number, string[]>();
  for (const id of [1, 2]) {
    const text = buildText(next);
    originals.set(id, text);
    remaining.set(id, framesOf(text, id, EPOCH));
  }
  const label = (id: number, what: string) => `seed ${seed} turn ${turn} message ${id}: ${what}`;
  let drops = 0;
  const joiner = new Joiner(EPOCH, () => {
    drops += 1;
  });
  const finished = new Map<number, number>();
  for (;;) {
    const open = [...remaining.keys()].filter((id) => (remaining.get(id)?.length ?? 0) > 0);
    if (open.length === 0) break;
    const id = open[next() % open.length];
    const wire = remaining.get(id)?.shift();
    if (wire === undefined) throw new Error(label(id, "no frame left to feed"));
    const frame = parse(wire);
    if (frame.kind === "piece") {
      const chunk = frame.chunk ?? "";
      const encoded = new TextEncoder().encode(chunk);
      expect(new TextDecoder().decode(encoded), label(id, "chunk survives the encoder")).toBe(chunk);
      expect(pieceBytes(chunk), label(id, "pieceBytes matches the encoded length")).toBe(encoded.length);
      if (frame.seq === 0) {
        // The opening quote lands the pair on the nominal cut; the cut must step back off it.
        expect(chunk.length, label(id, "first piece steps back off the pair")).toBe(PIECE_BYTES - 1);
      }
      expect(joiner.take(frame), label(id, "a piece answers nothing")).toBeNull();
    } else {
      expect(frame.kind, label(id, "the last frame is the head")).toBe("joined");
      expect(joiner.take(frame), label(id, "the head completes the message")).toBe(originals.get(id));
      finished.set(id, (finished.get(id) ?? 0) + 1);
    }
  }
  expect(drops, `seed ${seed} turn ${turn}: nothing dropped`).toBe(0);
  expect(finished.get(1), `seed ${seed} turn ${turn}: first message finished once`).toBe(1);
  expect(finished.get(2), `seed ${seed} turn ${turn}: second message finished once`).toBe(1);
}

/** One message loses a middle piece and answers early; the other must still read. */
function interruptSeedTurn(seed: number, turn: number): void {
  const next = drawsFromSeed(seed);
  const texts = new Map<number, string>();
  const wires = new Map<number, string[]>();
  for (const id of [1, 2]) {
    const text = buildText(next);
    texts.set(id, text);
    wires.set(id, framesOf(text, id, EPOCH));
  }
  const label = (id: number, what: string) => `seed ${seed} turn ${turn} message ${id}: ${what}`;
  let drops = 0;
  const joiner = new Joiner(EPOCH, () => {
    drops += 1;
  });
  const first = wires.get(1) ?? [];
  const second = wires.get(2) ?? [];
  expect(first.length, `seed ${seed} turn ${turn}: first message has more than one frame`).toBeGreaterThan(1);
  expect(second.length, `seed ${seed} turn ${turn}: second message has more than one frame`).toBeGreaterThan(1);
  // First pieces of both, in the drawn order.
  const order = next() % 2 === 0 ? [first, second] : [second, first];
  for (const frames of order) {
    expect(joiner.take(parse(frames[0])), `seed ${seed} turn ${turn}: a first piece answers nothing`).toBeNull();
  }
  // The interrupted message skips its middle piece; its head sees a wrong count.
  const head = first[first.length - 1];
  expect(joiner.take(parse(head)), label(1, "a head with a missing piece answers nothing")).toBeNull();
  expect(drops, `seed ${seed} turn ${turn}: the interrupted head drops once`).toBe(1);
  // The other message finishes intact.
  let whole: string | null = null;
  for (let i = 1; i < second.length; i += 1) {
    const frame = parse(second[i]);
    if (frame.kind === "piece") expect(joiner.take(frame), label(2, "a later piece answers nothing")).toBeNull();
    else whole = joiner.take(frame);
  }
  expect(whole, label(2, "the other message still finishes")).toBe(texts.get(2));
  // Replaying the interrupted message from its first piece recovers it, no further drops.
  let replay: string | null = null;
  for (const wire of first) {
    const frame = parse(wire);
    if (frame.kind === "piece") expect(joiner.take(frame), label(1, "a replayed piece answers nothing")).toBeNull();
    else replay = joiner.take(frame);
  }
  expect(replay, label(1, "the replayed message recovers")).toBe(texts.get(1));
  expect(drops, `seed ${seed} turn ${turn}: no drops beyond the one`).toBe(1);
}

describe("two messages interleaved across the bridge", () => {
  for (const seed of [87, 88]) {
    for (const turn of [1, 2, 3, 4]) {
      it(`seed ${seed} turn ${turn}: interleaved pieces rejoin both messages`, () => {
        interleaveSeedTurn(seed, turn);
      });
      it(`seed ${seed} turn ${turn}: an interrupted message leaves the other readable`, () => {
        interruptSeedTurn(seed, turn);
      });
    }
  }
});