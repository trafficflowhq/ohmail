"use client";

/**
 * THE ONE UNDO DOOR. Every toast that offers Undo is raised through here, and the capsule's button and the `z` key
 * press ONE consume-once take of an act: never the same act twice. The acts stand in the order they were pressed. `z`
 * takes the newest one back, and pressed again the one before it, each for as long as its own offer runs. An act whose
 * time is over ends the walk: nothing older is taken back past it, so no act is undone out of order. With nothing
 * left `z` does nothing and claims nothing.
 */
import type { ToastFn, ToastOptions } from "./report.js";

/** A press whose Undo offer is still on its way (`expect`); `z` before the offer marks it asked. */
export interface UndoClaim {
  asked: boolean;
}

/** `undo: true` on an action is what arms `z`; any other action (a verdict's own press) does not.
 *  `claim` names the press the offer answers, so a `z` that came first takes it at once. */
export type UndoToastOptions = ToastOptions & { undo?: boolean; claim?: UndoClaim; progress?: boolean };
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
  /** That press answered with no offer (refused, or replaced by a newer one). An offer already raised stands. */
  drop: (claim: UndoClaim) => void;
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
    readonly until: number;
    readonly fades: boolean;
  } | null;
  /** `z` came for this act while it, or a newer one it waits behind, had no answer yet. */
  asked: boolean;
}

/** More acts than anyone takes back in one window. */
const KEPT_ACTS = 30;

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
  const drop = (claim: UndoClaim): void => {
    const act = acts.find((x) => x.claim === claim);
    if (act === undefined || act.offer !== null) return;
    remove(act);
    settleAsked();
  };
  const toast: UndoToastFn = (message, options) => {
    const { undo, claim, progress, ...plain } = options ?? {};
    const onAction = plain.onAction;
    if (!undo || !onAction || plain.signal?.aborted) {
      if (claim) drop(claim);
      show(message, options === undefined ? undefined : plain);
      return;
    }
    const known = claim === undefined ? undefined : acts.find((act) => act.claim === claim);
    if (progress && known !== undefined && known === top()) for (const act of acts) act.offer?.hide();
    known?.offer?.hide();
    const act = known ?? add({ claim, since: now(), offer: null, asked: claim?.asked ?? false });
    const view = new AbortController();
    const cancel = (): void => {
      if (act.offer !== offer) return;
      remove(act);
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
    const until =
      plain.actionDeadline ??
      (plain.actionUntilPressed ? Infinity : now() + (plain.duration ?? TOAST_DEFAULT_MS));
    const offer = {
      take,
      hide: () => view.abort(),
      until,
      fades: plain.undoDuringFade === true || plain.actionDeadline === undefined,
    };
    act.offer = offer;
    // `z` came before the offer: the undo it asked for happens now, and the offer is never shown.
    if (act.asked) {
      settleAsked();
      return;
    }
    plain.signal?.addEventListener("abort", cancel, { once: true });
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
      add({ claim, since: now(), offer: null, asked: false });
      return claim;
    },
    drop,
    ownsOffer: (claim) => acts.some((act) => act.claim === claim),
    newest: (claim) => top()?.claim === claim,
    press: () => {
      // A press that never answered lets go.
      acts = acts.filter((act) => act.offer !== null || now() - act.since <= PENDING_MS);
      settleAsked();
      const act = acts.filter((x) => !x.asked).pop();
      if (act === undefined) return false;
      if (act.offer !== null && !isOpen(act, now())) {
        acts = acts.filter((x) => x.asked);
        return false;
      }
      act.asked = true;
      if (act.claim) act.claim.asked = true;
      settleAsked();
      return true;
    },
  };
}
