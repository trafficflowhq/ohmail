/**
 * AFTER A VERB — what the reading pane does once an action has moved the open message.
 *
 * Every verb used to drop the split column to "Nothing open." — a re-pick per verb. The choice is
 * per device, like picture quality (no server in it), read AT THE MOMENT the pane reacts so a
 * change applies to the next verb: `advance` opens the next message (the row below the acted one,
 * else above), `stay` leaves the phone reader on the letter or rests the split pane,
 * and `close` returns to the list.
 */

/**
 * `advance` by default — the decision the review ranked first, not an omission: the person who
 * just pressed a verb is mid-triage, and the next message is what they came for. The other two
 * values exist for the people who mean them.
 */

import { durableSet } from "../storage/durable.js";
import { scopeSuffix, type StorageScope } from "../storage/scope.js";

export const AFTER_VERB_CHOICES = ["advance", "stay", "close"] as const;

export type AfterVerbChoice = (typeof AFTER_VERB_CHOICES)[number];

export const DEFAULT_AFTER_VERB: AfterVerbChoice = "advance";

/**
 * One key, scoped per account exactly as picture quality is (`image-quality.ts`): the scope the reader's shell hands
 * in. No scope keeps the bare key; a scope nobody handed in is refused.
 */
export const AFTER_VERB_STORAGE_KEY = "ohmail.ui.reader.afterVerb";

export function afterVerbKeyFor(scope: StorageScope): string {
  scopeSuffix(scope);
  return scope === null ? AFTER_VERB_STORAGE_KEY : `${AFTER_VERB_STORAGE_KEY}:${scope}`;
}

function isAfterVerbChoice(v: unknown): v is AfterVerbChoice {
  return typeof v === "string" && (AFTER_VERB_CHOICES as readonly string[]).includes(v);
}

export function readAfterVerb(scope: StorageScope): AfterVerbChoice {
  const key = afterVerbKeyFor(scope);
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    if (!ls) return DEFAULT_AFTER_VERB;
    if (scope !== null) {
      const scoped = ls.getItem(key);
      if (isAfterVerbChoice(scoped)) return scoped;
    }
    const bare = ls.getItem(AFTER_VERB_STORAGE_KEY);
    if (isAfterVerbChoice(bare)) return bare;
    return DEFAULT_AFTER_VERB;
  } catch {
    return DEFAULT_AFTER_VERB;
  }
}

export function writeAfterVerb(choice: AfterVerbChoice, scope: StorageScope): void {
  // A refused jar is announced once by the door itself; the choice still holds for the session.
  durableSet(afterVerbKeyFor(scope), choice, "reader.afterVerb");
}

/**
 * A verb was dispatched on the message whose id this carries; the pane reacts only if that row
 * then LEAVES the list while the marker is fresh — which is what separates "my verb moved it"
 * from a drain applying another device's work, the case that must never move the cursor.
 */
export interface ActedMarker {
  id: string;
  /** `Date.now()` at dispatch. An optimistic removal lands within a frame; 5 s is generous. */
  at: number;
}

export const ACTED_FRESH_MS = 5_000;

/** A marker is fresh between zero and the window: a clock correction can move "now" before the action. */
export function actionIsFresh(at: number, now: number): boolean {
  const age = now - at;
  return age >= 0 && age <= ACTED_FRESH_MS;
}

/** A list row as the walk needs it: its key and the messages it stands for. */
export interface RowInOrder {
  key: string;
  members: readonly { id: string }[];
}

/**
 * The row to advance to, walked over the ROWS the list held before the verb (a folded row sits
 * where its first member places it, not where the acted message does): the first row below the
 * one holding `actedId` that still stands, else the nearest one above. Never the acted row itself,
 * even when part of it stays.
 */
export function nextRowAfter(
  before: readonly RowInOrder[],
  standing: ReadonlySet<string>,
  actedId: string,
): string | null {
  const at = before.findIndex((r) => r.members.some((m) => m.id === actedId));
  if (at < 0) return null;
  for (let i = at + 1; i < before.length; i++) {
    if (standing.has(before[i]!.key)) return before[i]!.key;
  }
  for (let i = at - 1; i >= 0; i--) {
    if (standing.has(before[i]!.key)) return before[i]!.key;
  }
  return null;
}
