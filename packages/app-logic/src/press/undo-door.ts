"use client";

/**
 * THE ONE UNDO DOOR. Every toast that offers Undo is raised through here, and the capsule's button and the `z` key
 * press ONE consume-once take of an act: never the same act twice. The acts stand in the order they were pressed. `z`
 * takes the newest one back, and pressed again the one before it, each for as long as its own offer runs. An act whose
 * time is over, or that was answered without a way back, ends the walk: nothing older is taken back past it, so no act
 * is skipped and none is undone out of order. With nothing
 * left `z` does nothing and claims nothing.
 */
import type { ToastFn, ToastOptions } from "./report.js";

/** A press whose Undo offer is still on its way (`expect`); `z` before the offer marks it asked. */
export interface UndoClaim {
  asked: boolean;
  /**
   * What this Undo cancels before anything is sent, for a press whose offer has not reached the
   * screen yet: `z` asks, and the cancellation runs at once — the cut waits for no answer and no
   * later offer, and the press it cut still completes onto this claim when its report arrives.
   */
  atOnce?: () => void;
}

/** `undo: true` on an action is what arms `z`; any other action (a verdict's own press) does not.
 *  `claim` names the press the offer answers, so a `z` that came first takes it at once. `shown` ends its time on the
 *  screen and leaves the act where it is; `signal` ends the offer itself. `atOnce` is what this Undo cancels before
 *  anything is sent: it runs when `z` asks, whatever newer act still waits. */
export type UndoToastOptions = ToastOptions & {
  undo?: boolean;
  claim?: UndoClaim;
  progress?: boolean;
  shown?: AbortSignal;
  atOnce?: () => void;
};
export type UndoToastFn = (message: string, options?: UndoToastOptions) => void;

export interface UndoDoor {
  /** Raise a sentence. With `undo` and `onAction` it is the live offer until it closes. */
  toast: UndoToastFn;
  /** The `z` key: take back the newest act that is not taken back yet. False when none is open. */
  press: () => boolean;
  /** Reserve `z` for a write awaiting its answer. `replace` also takes the current capsule off the screen. */
  expect: (opts?: { replace?: boolean }) => UndoClaim;
  /** Whether this press can still be taken back, the newest one or one before it. */
  ownsOffer: (claim: UndoClaim) => boolean;
  /** Whether this press is the newest that can be taken back: the one the screen speaks of. */
  newest: (claim: UndoClaim) => boolean;
  /** That press answered with no way back: it keeps its place, and `z` stops there. `superseded`: a newer press for the
   *  same thing stands for it, so it leaves. An offer already raised stands. */
  drop: (claim: UndoClaim, superseded?: boolean) => void;
}

/** The key the shell binds to the door's press; the capsule names it on its button. */
const UNDO_KEY = "z";

/** `ToastHost`'s own default, for an offer that names no duration. */
const TOAST_DEFAULT_MS = 2600;

/** How long an unanswered press keeps `z` for itself. */
const PENDING_MS = 8000;

/** Undo was pressed, so an answer can still follow in this call. */
export const UNDO_PRESSED = Symbol("Undo pressed");

/** A quick reply replaces the pending offer before its sentence ever reaches the screen. */
export function showIfPending(signal: AbortSignal, show: () => void): void {
  if (signal.aborted) return;
  const timer = setTimeout(show, 400);
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
}

/** One act in the order of the presses: its offer, or none while its answer is on the way. */
interface Act {
  readonly claim: UndoClaim | undefined;
  readonly since: number;
  offer: {
    readonly take: () => void;
    readonly hide: () => void;
    /** What this Undo cancels before anything is sent; `z` runs it the moment it asks. */
    readonly atOnce?: () => void;
    readonly until: number;
    readonly fades: boolean;
  } | null;
  /** `z` came for this act while it, or a newer one it waits behind, had no answer yet. */
  asked: boolean;
  /** Its `atOnce` has run: cut once, not on every later offer of the same act. */
  cut?: boolean;
  /** Answered with no way back, or its offer was withdrawn. */
  closed: boolean;
}

/** More acts than anyone takes back in one window. */
const KEPT_ACTS = 30;

/** An offer as its options say it: how long it runs, and whether it still counts while its capsule fades. */
const offerOf = (
  o: ToastOptions,
  at: number,
  take: () => void,
  hide: () => void,
  atOnce: (() => void) | undefined,
): NonNullable<Act["offer"]> => ({
  take,
  hide,
  ...(atOnce === undefined ? {} : { atOnce }),
  until: o.actionDeadline ?? (o.actionUntilPressed ? Infinity : at + (o.duration ?? TOAST_DEFAULT_MS)),
  fades: o.undoDuringFade === true || o.actionDeadline === undefined,
});

/** `z` asked for this act. What it cancels before anything is sent is cut at once, whatever newer act
 *  still waits for its answer: a cancellation of something not yet sent never waits. The offer's own
 *  callback when an offer stands, else the claim's (a press whose report has not reached the screen
 *  yet). Cut once, and only once an offer stands to carry it. */
const askFor = (act: Act): void => {
  act.asked = true;
  if (act.claim) act.claim.asked = true;
  const once = act.offer?.atOnce ?? act.claim?.atOnce;
  if (once === undefined || act.cut) return;
  act.cut = true;
  once();
};

/** Whether an act's own offer still runs. */
const isOpen = ({ offer }: Act, at: number): boolean =>
  offer !== null && (offer.fades ? at <= offer.until : at < offer.until);

export function createUndoDoor(show: ToastFn, now: () => number = () => Date.now()): UndoDoor {
  let acts: Act[] = [];
  const top = (): Act | undefined => acts[acts.length - 1];
  const remove = (act: Act): void => {
    acts = acts.filter((x) => x !== act);
  };
  const add = (act: Act): Act => {
    acts = [...acts, act].slice(-KEPT_ACTS);
    return act;
  };
  /** The acts `z` already asked for go back newest first, up to one that has no answer yet. */
  const settleAsked = (): void => {
    const newestAsked = (): Act | undefined => acts.filter((act) => act.asked).pop();
    for (let act = newestAsked(); act !== undefined && act.offer !== null; act = newestAsked()) {
      remove(act);
      act.offer.take();
    }
  };
  const drop = (claim: UndoClaim, superseded = false): void => {
    const act = acts.find((x) => x.claim === claim);
    if (act === undefined || act.offer !== null) return;
    // `z` came for it already, or a newer press stands in its place: nothing is left to stop at.
    if (act.asked || (superseded && act !== top())) remove(act);
    else act.closed = true;
    settleAsked();
  };
  const toast: UndoToastFn = (message, options) => {
    const { undo, claim, progress, shown, atOnce, ...plain } = options ?? {};
    const onAction = plain.onAction;
    if (!undo || !onAction || plain.signal?.aborted) {
      if (claim) drop(claim);
      show(message, options === undefined ? undefined : plain);
      return;
    }
    const known = claim === undefined ? undefined : acts.find((act) => act.claim === claim);
    if (progress && known !== undefined && known === top()) for (const act of acts) act.offer?.hide();
    known?.offer?.hide();
    const act =
      known ?? add({ claim, since: now(), offer: null, asked: claim?.asked ?? false, closed: false });
    const view = new AbortController();
    const cancel = (): void => {
      if (act.offer !== offer) return;
      act.offer = null;
      if (act.asked) remove(act);
      else act.closed = true;
      view.abort();
      settleAsked();
    };
    let taken = false;
    const take = (): void => {
      if (taken) return;
      taken = true;
      plain.signal?.removeEventListener("abort", cancel);
      view.abort(UNDO_PRESSED);
      onAction();
    };
    const offer = offerOf(plain, now(), take, () => view.abort(), atOnce);
    const { until } = offer;
    act.offer = offer;
    act.closed = false;
    // `z` came before the offer: the undo it asked for happens now, and the offer is never shown.
    if (act.asked) {
      askFor(act);
      settleAsked();
      return;
    }
    plain.signal?.addEventListener("abort", cancel, { once: true });
    shown?.addEventListener("abort", () => view.abort(), { once: true, signal: view.signal });
    // A newer act's report has the screen: this one's answer only becomes the next step back. A newer act still
    // without its answer shows nothing, so this one is reported meanwhile.
    if (known !== undefined && acts.slice(acts.indexOf(act) + 1).some((newer) => newer.offer !== null))
      return;
    const display = () => {
      if (progress && (top() !== act || act.offer !== offer || now() >= until)) return;
      show(message, {
        ...plain,
        ...(progress ? { duration: until - now() } : {}),
        actionKey: UNDO_KEY,
        onAction: () => {
          if (act.offer !== offer || taken || view.signal.aborted) return;
          remove(act);
          // The host already keeps a dead button off the screen; the act's own deadline is asked once more.
          if (!plain.undoDuringFade && plain.actionDeadline !== undefined && now() >= plain.actionDeadline)
            view.abort();
          else take();
        },
        signal: view.signal,
      });
    };
    if (progress) showIfPending(view.signal, display);
    else display();
  };
  return {
    toast,
    expect: (opts) => {
      if (opts?.replace) for (const act of acts) act.offer?.hide();
      const claim = { asked: false };
      add({ claim, since: now(), offer: null, asked: false, closed: false });
      return claim;
    },
    drop,
    ownsOffer: (claim) => acts.some((act) => act.claim === claim && !act.closed),
    newest: (claim) => top()?.claim === claim && top()?.closed === false,
    press: () => {
      // A press that never answered lets go of `z`, but keeps its place.
      acts = acts.filter((act) => !act.asked || act.offer !== null || now() - act.since <= PENDING_MS);
      for (const act of acts) if (act.offer === null && now() - act.since > PENDING_MS) act.closed = true;
      settleAsked();
      const act = acts.filter((x) => !x.asked).pop();
      if (act === undefined) return false;
      if (act.closed || (act.offer !== null && !isOpen(act, now()))) {
        acts = acts.filter((x) => x.asked);
        return false;
      }
      askFor(act);
      settleAsked();
      return true;
    },
  };
}
