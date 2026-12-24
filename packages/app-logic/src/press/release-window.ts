import type { EngineMutation, RuleEntity as RuleDTO } from "@ohmail/wire";
import type { EntityReader, MutationResult, RoutingOpen, OhmailEngine } from "@ohmail/client-engine";
import type { ReleasePressInput } from "./routing-undo.js";
import type { UndoClaim } from "./undo-door.js";

/**
 * WHO a grouped report belongs to, handed to the shell's own offer so the reversals dispatch on
 * the engine the press came from and the offer ends with that mount's lifetime — never a second
 * Undo stack.
 */
export interface GroupedUndoOwner {
  engine: OhmailEngine;
  /** The mount's lifetime signal: an answer that outlives it is discarded, not offered. */
  signal: AbortSignal;
  /**
   * Resolves once every ORIGINAL answer the group sent has settled — the gate the Undo waits behind
   * before it builds any inverse, so no reversal is guessed from an answer still in flight. Only the
   * sent answers are awaited: a cancelled or replaced press is never waited on.
   */
  ready?: () => Promise<boolean>;
  /** Whether the success line may be said — `false` where a sender's reversal was skipped. */
  shouldReportSuccess?: () => boolean;
}

/**
 * THE SHELL'S ROUTING WINDOW, for the release presses — the one Move's rule change is held in
 * (`routing-undo.ts`), and the Undo offer every held window raises through the one door.
 */
export interface ScreenerReleaseWindow {
  /** Send a release through the filing dispatcher and keep its receipt for Undo. */
  send: (mutation: EngineMutation) => Promise<MutationResult>;
  hold: (press: ReleasePressInput) => RoutingOpen;
  /**
   * Take back the held press about this sender, named by ITS OWN press id; `true` only when
   * that exact press is the one the window holds. An earlier press's Undo must never cancel the
   * later decision that replaced it — the window holds one press per sender, and the id is how a
   * stale offer learns it is stale.
   */
  cancel: (address: string, id: string) => boolean;
  /** Start the held press's window again from now, when its offer reaches the screen. A `pressId`
   *  names the press the offer means; a mismatch is refused before the window is touched. */
  restart: (address: string, pressId?: string) => boolean;
  /**
   * THE SHELL'S ONE UNDO RESERVATION, for a press that raises its report only after its answers
   * have landed: `z` pressed before the report is kept for this press, and the report is published
   * onto the reserved claim. Null where the shell cannot reserve one (it is going away). Absent
   * over a window that was never given the reservation facility.
   */
  reserve?: () => {
    claim: UndoClaim;
    signal: AbortSignal;
    ownsOffer: () => boolean;
    newest: () => boolean;
    drop: () => void;
  } | null;
  toastWithUndo: (
    sentence: string,
    /** The reversals, or a function read at Undo time — a group builds its own from the answers. */
    inverses: readonly EngineMutation[] | (() => EngineMutation[]),
    held?: { cancel?: () => boolean; undone: string | (() => void); skipInversesOnCancel?: boolean },
    /** The reserved claim, so a `z` pressed before this report was published takes it at once. */
    claim?: UndoClaim,
    /** Whose engine dispatches the reversals and whose lifetime ends the offer. */
    owner?: GroupedUndoOwner,
  ) => void;
  /** The rules a press past the gate plans over (`pressRules`), the routing window's; unset, the local rows. */
  planOver?: { current: ((reader: EntityReader) => readonly RuleDTO[]) | null };
}
