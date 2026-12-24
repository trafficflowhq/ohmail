/**
 * WHAT THE SERVER'S ANSWER TO A DISCARD SAYS: one place turns the verdict into its sentence, and into
 * whether the row stands again.
 */
import type { PressVerdict } from "@ohmail/client-engine";
import type { UndoToastFn } from "../press/undo-door.js";
import type { DiscardIntent, DiscardWords } from "./discard-window.js";

/** What the server's answer says, and whether the row stands again. */
export function sayVerdict(
  verdict: PressVerdict,
  intent: DiscardIntent,
  w: DiscardWords,
  say: UndoToastFn,
  show: (on: boolean) => void,
): void {
  switch (verdict.kind) {
    case "refused":
      show(false);
      say(
        verdict.refusal?.code === "discard_unsupported"
          ? w.unsupported
          : w.refused(verdict.refusal?.message?.trim() || null),
      );
      return;
    case "queued":
      // The organizer's wait painted the row back; this client's own retry keeps it gone.
      if (verdict.wait === "organizer") show(false);
      say(w.queued(verdict.wait));
      return;
    case "applied":
      if (intent.withdrew) say(w.notSent);
      else if (intent.pending) say(w.discarded);
      return;
    case "silent":
      return;
    default: {
      const unhandled: never = verdict;
      void unhandled;
      show(false);
      say(w.refused(null));
    }
  }
}
