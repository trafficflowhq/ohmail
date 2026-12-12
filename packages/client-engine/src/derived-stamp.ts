import type { EntityReader } from "./store.js";

/**
 * TYPES NO WHOLE-MIRROR DERIVATION READS — the deny list a shell's derived stamp asks with
 * (`reader.stampExcept(NOT_DERIVED_FROM)`), one list for the web and the phone.
 *
 * A `message_body` is read one message at a time, by id, at the moment a surface draws it; no
 * pile, count, partition or projection lists them. Everything else the mirror holds is fair game
 * for a derivation, which is why this is a DENY list: a type added later is watched by default,
 * and the day a selector learns to read bodies the honest failure is a needless rebuild. A surface
 * that draws a body subscribes to the body stamp itself.
 */
export const NOT_DERIVED_FROM: readonly string[] = ["message_body"];

/**
 * The stamp a derivation is keyed on: everything the mirror holds but a letter's text, which no pile, group or row
 * reads (`NOT_DERIVED_FROM`). Every open writes a text, and the letters beside the cursor are read ahead. A reader
 * that keeps no stamp per type (a hand-made one) answers its version.
 */
export function derivedStamp(reader: EntityReader): number {
  return typeof reader.stampExcept === "function" ? reader.stampExcept(NOT_DERIVED_FROM) : reader.version();
}

/** What one reader's derivation keeps for one derived stamp: an answer per row held open. */
export type KeptPerHeld<T> = WeakMap<object, { v: number; answers: Map<string | null, T> }>;

/** How many held rows' answers a stamp keeps: the list's, the press's, and the ones before. */
const HELD_ANSWERS_KEPT = 4;

/**
 * The answer kept for this stamp and held row, or `make`'s, kept beside the others of the stamp. A press holds its
 * row before the list asks with it, so one answer per stamp would be rebuilt by each in turn.
 */
export function keptPerHeld<T>(
  kept: KeptPerHeld<T>,
  reader: object,
  v: number,
  openHeld: string | null,
  make: () => T,
): T {
  let entry = kept.get(reader);
  const hit = entry?.v === v ? entry.answers.get(openHeld) : undefined;
  if (hit !== undefined) return hit;
  const answer = make();
  if (entry?.v !== v) {
    entry = { v, answers: new Map() };
    kept.set(reader, entry);
  }
  if (entry.answers.size >= HELD_ANSWERS_KEPT) entry.answers.delete(entry.answers.keys().next().value ?? null);
  entry.answers.set(openHeld, answer);
  return answer;
}
