import type { EngineMutation, ScreenerSenderDTO } from "@ohmail/wire";
import { tallyVerdicts, type PressVerdict } from "@ohmail/client-engine";
import type { PressObserver } from "./group-undo.js";

/**
 * WHAT A RELEASE PATH HANDS THE PRESS instead of publishing its own sentence.
 *
 * One press over several ticked senders raises ONE report and ONE Undo — so each sender's path
 * gives its real result to a collector when one is handed, and keeps publishing exactly as before
 * when none is. A record is the whole answer for one sender: what the press held, what it sent and
 * what each press came back as, the way back of what STOOD, the pin to restore, and the ending.
 * The inverses here are read off the PRE-PRESS mirror and kept per message, so a partial release
 * carries the reversal of the move that landed even when another move for the same sender was
 * refused — and no membership is ever reconstructed from the pile at Undo time.
 */

/** The ending of one sender's release: refused, waiting for another computer, or done. */
export type KeptReleaseStatus = "refused" | "waiting" | "done";

/**
 * WHAT A RELEASE PATH HELD FOR ITS SENDER, and the KIND of hold. The three kinds are the three
 * things `pressId` used to mean, told apart so a group's Undo never has to guess which door to
 * knock on: a routing-window hold (cancelled by `window.cancel(address, id)`), an armed decision
 * (taken back as the waiting queue's Undo does), or an ask-again override (whose key leaves
 * `s.overrides`). `null` where the press held nothing.
 */
export interface KeptHold {
  kind: "window" | "decision" | "override";
  /** The id the hold is recorded under — the window's press id, the pending decision's id, or the override key. */
  id: string;
}

/** ONE SENDER'S ANSWER TO ONE PRESS, as its release path hands it to the collector. */
export interface KeptReleaseRecord {
  /** The sender the press acted on. */
  sender: ScreenerSenderDTO;
  /** What was held for this sender and of which kind, or null where nothing was held. */
  held: KeptHold | null;
  /** What was sent and answered: each mutation beside the verdict its own press got. */
  sent: ReadonlyArray<{ mutation: EngineMutation; verdict: PressVerdict }>;
  /** The ready inverses — the way back of the presses that STOOD, from the pre-press read. */
  inverses: ReadonlyArray<EngineMutation>;
  /** The way back of the held rule write, owed ONLY when its hold could not be cancelled any more; empty where nothing was held. */
  ruleInverses: ReadonlyArray<EngineMutation>;
  /** The pin to restore, with its place in the list; null where the press dropped no pin. */
  pin: { sender: ScreenerSenderDTO; at: number } | null;
  /** Whether it is refused, waiting for another computer, or done. */
  status: KeptReleaseStatus;
  /**
   * The sentence this path would have said for this sender's result, when it has one of its own to
   * hand over. CARRIED FOR A PART THAT STOOD and null otherwise — a redundant press (nothing was
   * done) and a refusal or a wait (the press counts those instead). A group's report therefore
   * counts the senders whose part STOOD rather than joining these sentences: five senders would be
   * five reports in a row. The sentence itself is what a single-sender press still says.
   */
  sentence: string | null;
}

/**
 * WHERE A RELEASE PATH HANDS ITS RECORD — the press collects one per sender, and speaks once.
 *
 * A group's collector also carries the registration hook: a release path that holds a window press
 * registers it here BEFORE the hold, so the group learns the press's ending (sent, replaced, held)
 * through the same collector it collects records through. Absent on a collector that has no group
 * behind it, and on the single-sender path, which holds nothing the group must know about.
 */
export interface KeptReleaseCollector {
  (record: KeptReleaseRecord): void;
  /** Hand the group a window press about to be held, and take back the observer its ending reports through. */
  register?: (press: { id: string; address: string }) => PressObserver;
}

/**
 * THE STATUS OF A SET OF VERDICTS — the same reading `releaseSaid` gives the reader: a refusal
 * anywhere makes the set refused, nothing refused but something waiting makes it waiting, and the
 * rest is done. An unanswered request is never a status of its own here: it is a verdict in
 * `sent`, and the press decides what to make of it.
 */
export function keptStatusOf(verdicts: readonly PressVerdict[]): KeptReleaseStatus {
  const tally = tallyVerdicts(verdicts);
  if (tally.refused > 0) return "refused";
  if (tally.queued > 0) return "waiting";
  return "done";
}

/**
 * WHETHER A VERDICT'S ACT STOOD, and so owes a way back: applied, or on this client's retry queue
 * to land on the next drive. A move recorded for the organizer's install has not happened yet, and
 * an inverse over it would move mail nobody moved. The same doctrine `shell-dispatch.ts` keeps.
 */
export function keptStands(verdict: PressVerdict): boolean {
  return verdict.kind === "applied" || (verdict.kind === "queued" && verdict.wait === "retry");
}
