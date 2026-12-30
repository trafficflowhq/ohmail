/**
 * Settings › Away responder: the one control in the product that sends mail on its own. A form with a Save, not live
 * controls: the row is a full replace and the message is prose, so nothing is written until Save, and the pane
 * always says which responder is STORED (a press on the switch is an edit, never "on").
 *
 * The rules of the shipped pane are kept here as transitions ({@link awayStep}) so every host keeps them; the shell's
 * hook reads and writes the row, re-reads it while a change travels, holds the leave, and steps the state with each
 * answer. Which piles may be answered is the engine's (`away-scope`), handed in as {@link AwayRules}.
 */

export type AwayAudience = "screened_in" | "everyone";
export type AwayThrottle = "always" | "per_message" | "per_day" | "per_week";

/** The row as it is stored and sent: every field, because a save replaces the whole of it. */
export interface AwayRow {
  readonly enabled: boolean;
  readonly body: string | null;
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  readonly audience: AwayAudience;
  readonly throttle: AwayThrottle;
  readonly piles: readonly string[];
}

/** Where a change sent to the install that organizes was turned away. */
export interface AwayRefusal {
  readonly holder: string | null;
  readonly refusal: "unreadable" | "other" | null;
}

/** What the last save said. */
export type AwayOutcome =
  | { readonly kind: "saved" }
  /** Not saved here: the install that organizes applies it on its next pass. */
  | { readonly kind: "asked" }
  | { readonly kind: "applied" }
  /** The row moved, and not by this request: it shows what is stored now. */
  | { readonly kind: "changedElsewhere" }
  | { readonly kind: "refused"; readonly by: AwayRefusal }
  /** On with no message. */
  | { readonly kind: "incomplete" }
  /** On with an end date that has passed. */
  | { readonly kind: "expired" }
  /** The write was refused: the edit stays, and the sentence says which responder is stored. */
  | { readonly kind: "failed" };

/** Whether the last save was refused. */
export const refusedOf = (outcome: AwayOutcome | null): boolean =>
  outcome !== null && ["failed", "incomplete", "expired", "refused"].includes(outcome.kind);

/** The engine's word on piles: the answerable set, the default, and the effective set for an audience. */
export interface AwayRules {
  readonly defaults: readonly string[];
  effective(piles: readonly string[], audience: AwayAudience): readonly string[];
}

export interface AwayState {
  /** The responder in force; `null` until it is read. */
  readonly saved: AwayRow | null;
  /** What was asked of the install that organizes and has no answer yet: the form stands on it meanwhile. */
  readonly waiting: AwayRow | null;
  /** What the person is editing; `null` until the row is read. */
  readonly draft: AwayRow | null;
  /** The row could not be read: nothing is drawn but the sentence. */
  readonly unreachable: boolean;
  /** A save is in flight. */
  readonly pending: boolean;
  /** What that save sends. */
  readonly sending: AwayRow | null;
  readonly outcome: AwayOutcome | null;
  /** What the change that travels asked for, to tell "applied" from "changed elsewhere"; `null` where it is not known. */
  readonly asked: AwayRow | null;
  /** A change is on its way to the install that organizes, whether or not the server repeats what it asks for. */
  readonly travels: boolean;
  /** This server says how a change stands: once it says nothing of one, that one ended without an answer. */
  readonly answers: boolean;
  /** What the server said last: only something else is news. */
  readonly told: AwayReading | null;
}

/** What one read of the server says. */
export interface AwayReading {
  /** The responder in force. */
  readonly row: AwayRow;
  /** When it last moved. */
  readonly at?: string | null;
  readonly refused: AwayRefusal | null;
  /** Whether a change still waits for its answer; `null` from a server that does not say. */
  readonly waits?: boolean | null;
  /** What that change asks for. */
  readonly asked?: AwayRow | null;
}

export type AwayEvent =
  | ({ readonly kind: "loaded" } & AwayReading)
  | { readonly kind: "unreadable" }
  | { readonly kind: "edit"; readonly patch: Partial<AwayRow> }
  /** Save pressed at `now` (ms): refused here when on with no message or an end date already gone. */
  | { readonly kind: "save"; readonly now: number }
  /** The server answered the save: written here, or `travelled` to the install that organizes. */
  | ({ readonly kind: "echoed"; readonly travelled: boolean } & Omit<AwayReading, "refused"> & {
        readonly refused?: AwayRefusal | null;
      })
  | { readonly kind: "refusedWrite" }
  /** A re-read found the row moved, the answer to a change that travelled, or one asked for on another device. */
  | ({ readonly kind: "heard" } & Omit<AwayReading, "row"> & { readonly row: AwayRow | null })
  /** The person chose to leave without saving. */
  | { readonly kind: "discard" };

export const AWAY_START: AwayState = {
  saved: null,
  waiting: null,
  draft: null,
  unreachable: false,
  pending: false,
  outcome: null,
  sending: null,
  asked: null,
  travels: false,
  answers: false,
  told: null,
};

const instant = (v: string | null): number | null => {
  if (v === null) return null;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
};
const asSet = (v: readonly string[]): string => [...new Set(v)].sort().join("\u001f");

/** Two rows ask for the same responder: the same instants, the same scope as a set. */
export function sameRow(a: AwayRow, b: AwayRow): boolean {
  return (
    a.enabled === b.enabled &&
    (a.body ?? null) === (b.body ?? null) &&
    instant(a.startsAt) === instant(b.startsAt) &&
    instant(a.endsAt) === instant(b.endsAt) &&
    a.audience === b.audience &&
    a.throttle === b.throttle &&
    asSet(a.piles) === asSet(b.piles)
  );
}

/** Whether the draft differs from the stored row as it would be sent: an empty message and an inert pile are nothing. */
export function awayUnsaved(draft: AwayRow, saved: AwayRow, rules: AwayRules): boolean {
  const asSent = (d: AwayRow): AwayRow => ({
    ...d,
    body: d.body || null,
    piles: rules.effective(d.piles, d.audience),
  });
  return !sameRow(asSent(saved), asSent(draft));
}

/** What the form stands on: the change still waiting for its answer, otherwise the responder in force. */
export const awayBase = (state: Pick<AwayState, "saved" | "waiting">): AwayRow | null =>
  state.waiting ?? state.saved;

/** Whether the person changed something the form does not stand on yet. */
export function awayEdited(state: AwayState, rules: AwayRules): boolean {
  const base = awayBase(state);
  return state.draft !== null && base !== null && awayUnsaved(state.draft, base, rules);
}

const sameAsk = (a: AwayRow | null, b: AwayRow | null): boolean =>
  a === null || b === null ? a === b : sameRow(a, b);

/** Whether a read says something else than the last one: a server may repeat a row the form knows better. */
export function awayNews({ told }: Pick<AwayState, "told">, reading: AwayReading): boolean {
  return (
    told === null ||
    !sameRow(told.row, reading.row) ||
    (told.at ?? null) !== (reading.at ?? null) ||
    (told.waits ?? null) !== (reading.waits ?? null) ||
    !sameAsk(told.asked ?? null, reading.asked ?? null) ||
    JSON.stringify(told.refused) !== JSON.stringify(reading.refused)
  );
}

/** The responder in force after an answer: a server that repeats the row it told before has not learned what was applied. */
const inForce = ({ told, saved }: AwayState, row: AwayRow): AwayRow =>
  told !== null && saved !== null && sameRow(told.row, row) ? saved : row;

type Heard = Extract<AwayEvent, { readonly kind: "heard" }>;

/** A read while the form is open: the row moved, or the change that travels was answered. An edit made meanwhile stays. */
function awayHeard(before: AwayState, event: Heard, rules: AwayRules): AwayState {
  const edited = awayEdited(before, rules);
  const { travels, asked, waiting: waited } = before;
  const state: AwayState = {
    ...before,
    told: event.row === null ? before.told : { ...event, row: event.row },
    answers: before.answers || typeof event.waits === "boolean",
  };
  const told = event.row && inForce(before, event.row);
  const settled = { ...state, saved: told ?? state.saved, waiting: null, asked: null, travels: false };
  if (event.refused) {
    const kept = travels ? (asked ?? state.draft) : (told ?? state.draft);
    return {
      ...settled,
      draft: edited ? state.draft : kept,
      outcome: { kind: "refused", by: event.refused },
    };
  }
  if (!told || !state.saved || !state.draft) return before;
  if (event.waits) {
    const waiting = event.asked && !(waited && sameRow(event.asked, waited)) ? event.asked : waited;
    return {
      ...state,
      saved: told,
      waiting,
      travels: true,
      asked: waiting ?? asked,
      draft: edited ? state.draft : (waiting ?? told),
      outcome: edited ? state.outcome : { kind: "asked" },
    };
  }
  if (!travels) {
    if (sameRow(told, state.saved)) return state;
    return {
      ...settled,
      draft: edited ? state.draft : told,
      outcome: { kind: "changedElsewhere" },
    };
  }
  if (event.waits !== false && before.answers) {
    // Nobody answered the change and it is no longer spoken of: it goes back to being an edit that is not saved.
    return { ...settled, draft: edited ? state.draft : (waited ?? told), outcome: null };
  }
  /* A server that says "applied" and moved nothing does not know what is in force there: it is what was asked for. */
  const untold = event.waits === false && event.at !== undefined && event.at === (before.told?.at ?? null);
  const row = (untold && asked) || told;
  const same = asked === null ? event.waits === false : sameRow(row, asked);
  return {
    ...settled,
    saved: row,
    draft: edited ? state.draft : row,
    outcome: { kind: same ? "applied" : "changedElsewhere" },
  };
}

/** One answer or press, applied, as the shipped pane holds them. */
export function awayStep(state: AwayState, event: AwayEvent, rules: AwayRules): AwayState {
  switch (event.kind) {
    case "loaded": {
      const waiting = (event.waits && event.asked) || null;
      return {
        ...state,
        saved: event.row,
        waiting,
        draft: waiting ?? event.row,
        asked: waiting,
        travels: event.waits === true,
        answers: typeof event.waits === "boolean",
        told: event,
        unreachable: false,
        outcome: event.refused
          ? { kind: "refused", by: event.refused }
          : event.waits
            ? { kind: "asked" }
            : null,
      };
    }
    case "unreadable":
      return { ...state, saved: null, waiting: null, travels: false, draft: null, unreachable: true };
    case "edit": {
      if (!state.draft) return state;
      const draft = { ...state.draft, ...event.patch };
      /* Narrowing the audience drops the Screener pile: the pair is refused at the write door. */
      const piles = event.patch.audience ? rules.effective(draft.piles, draft.audience) : draft.piles;
      const next: AwayState = { ...state, draft: { ...draft, piles }, outcome: null };
      // Typed and taken back: the form stands on the change that waits again, and says so.
      return next.travels && !awayEdited(next, rules) ? { ...next, outcome: { kind: "asked" } } : next;
    }
    case "save": {
      const { draft } = state;
      if (state.pending || !draft) return state;
      if (draft.enabled && (draft.body ?? "").trim().length === 0)
        return { ...state, outcome: { kind: "incomplete" } };
      const ends = instant(draft.endsAt);
      if (draft.enabled && ends !== null && ends < event.now)
        return { ...state, outcome: { kind: "expired" } };
      return { ...state, pending: true, outcome: null, sending: draft };
    }
    case "echoed": {
      const { sending } = state;
      const editedMeanwhile =
        state.draft !== null && sending !== null && awayUnsaved(state.draft, sending, rules);
      const waiting = event.travelled ? (event.asked ?? sending) : null;
      const told = { ...event, refused: event.refused ?? null };
      const next: AwayState = {
        ...state,
        saved: event.travelled ? inForce(state, event.row) : event.row,
        waiting,
        asked: waiting,
        sending: null,
        travels: event.travelled,
        answers: typeof event.waits === "boolean",
        told,
        draft: editedMeanwhile ? state.draft : (waiting ?? event.row),
        pending: false,
        outcome: { kind: event.travelled ? "asked" : "saved" },
      };
      // The answer to a save can already say what became of it.
      return event.travelled && (event.refused || event.waits === false)
        ? awayHeard(next, { ...told, kind: "heard" }, rules)
        : next;
    }
    case "refusedWrite":
      // A change that travelled before this save still does, and its answer is measured by what it asked for.
      return { ...state, pending: false, sending: null, outcome: { kind: "failed" } };
    case "heard":
      return awayHeard(state, event, rules);
    case "discard":
      return { ...state, draft: awayBase(state), outcome: state.travels ? { kind: "asked" } : null };
  }
}

/** One pile the responder may answer, as the control draws it. */
export interface AwayPileChoice {
  readonly pile: string;
  /** The word the shared `place` vocabulary names it by. */
  readonly word: "ohbox" | "reads" | "receipts" | "screener";
  /** In the effective scope: drawn pressed. */
  readonly on: boolean;
  /** The Ohbox while it is answered: always answered, not a choice. */
  readonly fixed: boolean;
  /** The Screener while the audience is the people let in: only with everyone. */
  readonly audienceLocked: boolean;
}

/**
 * The piles as the control draws them, from the engine's answerable set in its order. Pressed is the EFFECTIVE scope,
 * never the stored array: a stored Screener beside "people I've let in" answers nobody, so it is not drawn pressed.
 */
export function awayPileChoices(
  answerable: readonly { readonly pile: string; readonly word: AwayPileChoice["word"] }[],
  draft: AwayRow,
  rules: AwayRules,
): readonly AwayPileChoice[] {
  const effective = rules.effective(draft.piles, draft.audience);
  return answerable.map(({ pile, word }) => {
    const on = effective.includes(pile);
    return {
      pile,
      word,
      on,
      fixed: word === "ohbox" && on,
      audienceLocked: word === "screener" && draft.audience !== "everyone",
    };
  });
}

/** The scope after one pile is pressed: over the engine's set, in its order, never reordered or invented. */
export function awayPilesAfter(
  choices: readonly AwayPileChoice[],
  pile: string,
  on: boolean,
): readonly string[] {
  return choices.filter((c) => (c.pile === pile ? on : c.on)).map((c) => c.pile);
}

/** Where the replies leave from: the service, this computer while it is open, or another install while it is. */
export type AwayRunsOn = "service" | "thisComputer" | "thisPhone" | { readonly host: string };

/** What the pane draws: the state, the piles, and the verbs the shell's hook wires. */
export interface AwayModel {
  readonly state: AwayState;
  readonly piles: readonly AwayPileChoice[];
  readonly runsOn: AwayRunsOn;
  /** The end dates as the reader's calendar writes them; the shell formats them. */
  readonly endsSaid: { readonly draft: string | null; readonly saved: string | null };
  /** The stored end date has passed while the stored responder is on. */
  readonly savedEnded: boolean;
  /** A leave is held: the pane asks before the edit is dropped. */
  readonly leaving: boolean;
  edit(patch: Partial<AwayRow>): void;
  /** Opens the shell's date picker at the control that asked. */
  pickEnd(anchor: HTMLElement): void;
  save(): void;
  /** The held leave's two answers. */
  discard(): void;
  keep(): void;
  /** Saves the edit, then leaves. */
  saveFirst(): void;
}
