import { useContext, useSyncExternalStore } from "react";
import type { AbandonedMutation } from "@ohmail/client-engine";
import { useChangesNeedingAttention } from "@ohmail/app-logic/engine";
import { ComposerContext } from "@ohmail/app-logic/writing/composer-record";
import type { RefusedHere } from "@ohmail/app-logic/writing/mail-send";

/** Where no composer stands above (a list mounted alone): no letter's draft says anything. */
const NO_LINE = (): (() => void) => () => {};
const NONE_REFUSED: ReadonlyMap<string, RefusedHere> = new Map();
const NO_REFUSALS = (): ReadonlyMap<string, RefusedHere> => NONE_REFUSED;

/**
 * A LETTER IS NOT TOLD TWICE. A send that was refused for good and whose draft carries that refusal is said by the
 * send line ("Not sent … Open") and on its row in Drafts. The notice of given-up changes leaves such a send out, so
 * one letter raises one notice; the list of changes still holds it, with Try again and Discard. The same letter
 * is known by its draft's row, or by the key its send went under where the press carried no row — and by the keys
 * its earlier presses went under, which the kept refusal remembers: a letter refused twice raises one notice.
 */
export function useSaidByItsDraft(): (change: AbandonedMutation) => boolean {
  const composer = useContext(ComposerContext);
  const kept = useSyncExternalStore(
    composer?.mailSend.subscribeLine ?? NO_LINE,
    composer?.mailSend.refused ?? NO_REFUSALS,
    composer?.mailSend.refused ?? NO_REFUSALS,
  );
  return (change) =>
    change.mutation.kind === "mail_send" &&
    ((change.mutation.draftId != null && kept.has(change.mutation.draftId)) ||
      [...kept.values()].some(
        (refusal) =>
          refusal.key === change.key ||
          (refusal.earlier !== undefined && refusal.earlier.includes(change.key) === true),
      ));
}

/** The changes that need the person, without the refused letters whose drafts say so: those are the send line's to tell. */
export function useUntoldChanges() {
  const { abandoned, queued, unreported } = useChangesNeedingAttention();
  const said = useSaidByItsDraft();
  return { abandoned, queued, unreported: unreported.filter((change) => !said(change)), said };
}
