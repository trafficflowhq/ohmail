/**
 * THE SCREENER'S KEYS, declared: j k walk, o lets a sender into the Ohbox, n screens them
 * out, s and a letter sends them to any place, Shift and o, r or c also marks their letters read, Enter accepts a real suggestion and nothing else, Shift+a
 * applies every suggestion, [ ] walk the sections without wrapping, s opens the sender's card, z takes back the last
 * decision, Escape closes what is open. No letter that means something else in the rest of the app decides here. A
 * key that cannot act now stays listed and inert.
 */
import type { KeyBinding } from "../keys/binding.js";
import type { ZoneListStep } from "../keys/zone-nav.js";
import {
  DECISION_CHORD,
  DECISION_KEY,
  DECISION_ORDER,
  DECISION_QUIET,
  type DecisionDestination,
} from "./decision.js";

export type KeySegment = "waiting" | "screened" | "spam";
const SEGMENT_ORDER: readonly KeySegment[] = ["waiting", "screened", "spam"];

/** The keys' words, read by the mount from the `screener` namespace. */
export interface ScreenerKeyWords {
  readonly next: string;
  readonly prev: string;
  readonly accept: string;
  readonly applyAll: string;
  readonly card: string;
  readonly segPrev: string;
  readonly segNext: string;
  readonly undo: string;
  readonly close: string;
  readonly file: Readonly<Record<DecisionDestination, string>>;
  readonly fileRead: Readonly<Record<DecisionDestination, string>>;
}

export interface ScreenerKeysInput {
  readonly words: ScreenerKeyWords;
  readonly segment: KeySegment;
  readonly step: { readonly down: (() => void) | null; readonly up: (() => void) | null };
  /** An actionable sender is open. */
  readonly decidable: boolean;
  readonly decide: (dest: DecisionDestination, read: boolean) => void;
  /** The open sender's real suggestion; null leaves Enter inert. */
  readonly suggested: DecisionDestination | null;
  readonly applyAll: (() => void) | null;
  readonly card: (() => void) | null;
  readonly go: (segment: KeySegment) => void;
  readonly undo: () => void;
  /** What Escape closes now (an ask, a menu, the open sender on one column); null when nothing is open. */
  readonly escape: (() => void) | null;
}

/**
 * THE LIST'S STEPS FOR THE KEYBOARD'S ZONES: the arrows down and up in the list are the very walk `j` and `k` take,
 * under the same words, and inert where that walk has no next sender.
 */
export function screenerListSteps(
  words: Pick<ScreenerKeyWords, "next" | "prev">,
  step: ScreenerKeysInput["step"],
): { readonly up: ZoneListStep; readonly down: ZoneListStep } {
  const of = (run: (() => void) | null, label: string): ZoneListStep => ({
    disabled: run === null,
    run: () => run?.(),
    label,
  });
  return { up: of(step.up, words.prev), down: of(step.down, words.next) };
}

/**
 * THE KEYS THAT FILE A SENDER. `sequences`: `s` and a letter is a chord of its own; on an open waiting sender it is not,
 * there `s` opens the card and the card takes the letter.
 */
function decisionKeys(input: {
  readonly words: ScreenerKeyWords;
  readonly sequences: boolean;
  readonly may: (dest: DecisionDestination, read: boolean) => boolean;
  readonly decide: (dest: DecisionDestination, read: boolean) => void;
}): KeyBinding[] {
  const { words, sequences, may, decide } = input;
  return DECISION_ORDER.flatMap((dest): KeyBinding[] => {
    const chord = DECISION_CHORD[dest];
    const file = (chord: string, helpOnly = false): KeyBinding => ({
      chord,
      helpOnly,
      group: "screener",
      label: words.file[dest],
      disabled: !may(dest, false),
      run: (e) => {
        if (!e.repeat) decide(dest, false);
      },
    });
    const placed = `s ${DECISION_KEY[dest]}`;
    const keys =
      chord === placed ? [file(placed, !sequences)] : [file(chord), ...(sequences ? [file(placed)] : [])];
    if (DECISION_QUIET.has(dest)) return keys;
    return [
      ...keys,
      {
        chord: `shift+${DECISION_KEY[dest]}`,
        group: "screener",
        label: words.fileRead[dest],
        disabled: !may(dest, true),
        run: (e) => {
          if (!e.repeat) decide(dest, true);
        },
      },
    ];
  });
}

/** The keys that decide about the open sender; with senders ticked they are the ticked ones' own, or rest. */
const ABOUT_THE_OPEN = new Set([
  "Enter",
  "s",
  ...Object.values(DECISION_KEY).flatMap((letter) => [letter, `s ${letter}`, `shift+${letter}`]),
]);

/** The list's keys while senders are ticked: what files, files the ticked ones, never the open one. */
export function pickedKeys(
  keys: readonly KeyBinding[],
  picked: Omit<Parameters<typeof decisionKeys>[0], "sequences">,
): KeyBinding[] {
  return [
    ...keys
      .filter(({ chord }) => !ABOUT_THE_OPEN.has(chord))
      /* Every suggestion at once is about everybody waiting: with some ticked it rests. */
      .map((key) => (key.chord === "shift+a" ? { ...key, disabled: true } : key)),
    ...decisionKeys({ ...picked, sequences: true }),
  ];
}

export function screenerKeys(input: ScreenerKeysInput): KeyBinding[] {
  const { words, segment } = input;
  const at = SEGMENT_ORDER.indexOf(segment);
  const inert = (run: (() => void) | null) => ({ disabled: run === null, run: () => run?.() });
  const decisions = decisionKeys({
    words,
    sequences: segment !== "waiting",
    may: (dest, read) => input.decidable && (read ? segment === "waiting" : segment !== dest),
    decide: input.decide,
  });
  const suggested = input.decidable ? input.suggested : null;
  return [
    { chord: "j", group: "navigate", label: words.next, ...inert(input.step.down) },
    { chord: "k", group: "navigate", label: words.prev, ...inert(input.step.up) },
    {
      chord: "Escape",
      group: "screener",
      label: words.close,
      ...inert(input.escape),
    },
    {
      chord: "Enter",
      group: "screener",
      label: words.accept,
      disabled: suggested === null,
      /* On a focused control Enter is the control's own press. */
      when: (e) => (e.target as HTMLElement | null)?.tagName !== "BUTTON",
      run: (e) => {
        if (e.repeat) return;
        if (suggested !== null) input.decide(suggested, e.shiftKey && !DECISION_QUIET.has(suggested));
      },
    },
    {
      chord: "shift+a",
      group: "screener",
      label: words.applyAll,
      disabled: segment !== "waiting" || input.applyAll === null,
      run: (e) => {
        if (!e.repeat && segment === "waiting") input.applyAll?.();
      },
    },
    {
      chord: "s",
      group: "screener",
      label: words.card,
      ...inert(segment === "waiting" && input.decidable ? input.card : null),
    },
    {
      chord: "[",
      group: "screener",
      label: words.segPrev,
      disabled: at <= 0,
      run: () => at > 0 && input.go(SEGMENT_ORDER[at - 1]!),
    },
    {
      chord: "]",
      group: "screener",
      label: words.segNext,
      disabled: at >= SEGMENT_ORDER.length - 1,
      run: () => at < SEGMENT_ORDER.length - 1 && input.go(SEGMENT_ORDER[at + 1]!),
    },
    { chord: "z", group: "screener", label: words.undo, run: () => input.undo() },
    ...decisions,
  ];
}
