import type { ReactNode } from "react";
import { SendStatus } from "@ohmail/ui/mail";
import { FilesNote, MissingFilesNote } from "../files/Files.js";
import { ForwardRefusal } from "../files/Forwarded.js";
import { elsewhereForSave, type WentElsewhere } from "./elsewhere.js";
import { canReassure, saveLines } from "./save-note.js";
import { requiredMissingAttachments } from "@ohmail/app-logic/writing/compose";
import { useWindowHost } from "../../frame/windows.js";
import { useText } from "../../text/index.js";
import { useWriting } from "../above.js";
import { sendWaits } from "../verbs/Verbs.js";

/**
 * The lines over the foot: that the letter's row went elsewhere (first, as today's said it above the rest), why a
 * letter whose send waits keeps the place that writes (the composition's sentence, before the send line), what
 * happened to the send, whether the letter is kept (the close refusal, the draft ceiling's line, why a press of Send
 * over a letter that went sent nothing with its offer, the account's refusal, the resumed note: `save-note.ts`), the
 * drafter's sentence, a forward's refusal, the files'.
 */
export function letterNote(
  { wait, send }: { readonly wait: string | null; readonly send: ReactNode | null },
  saving: ReturnType<typeof useLetterSaveLines>["saving"],
  long: string | null,
  notice: string | null,
  refusal: string | null,
  files: string | null,
  went: WentElsewhere,
): ReactNode {
  const kept = [...saving.before, ...saving.after];
  const { recovery, scheduleRefusal } = saving;
  if (
    went.note === null &&
    wait === null &&
    send === null &&
    recovery === null &&
    kept.length === 0 &&
    long === null &&
    notice === null &&
    refusal === null &&
    files === null &&
    scheduleRefusal === null
  )
    return undefined;
  return (
    <>
      {went.note !== null ? (
        <SendStatus
          place={went.offers ? "foot" : "start"}
          acts={went.offers ? [{ label: went.offerLabel, onPress: went.sendAsNew }] : undefined}
        >
          {went.note}
        </SendStatus>
      ) : null}
      {wait !== null ? <SendStatus place="start">{wait}</SendStatus> : null}
      {send}
      {saving.before.map((line) => (
        <SendStatus key={line} place="start">
          {line}
        </SendStatus>
      ))}
      {long !== null ? <SendStatus place="start">{long}</SendStatus> : null}
      {went.told && went.refusal !== null ? <SendStatus place="foot">{went.refusal}</SendStatus> : null}
      {saving.after.map((line) => (
        <SendStatus key={line} place="start" sign={line === saving.quiet ? "write" : undefined}>
          {line}
        </SendStatus>
      ))}
      {notice !== null ? (
        <SendStatus place="end" sign="spark">
          {notice}
        </SendStatus>
      ) : null}
      {refusal !== null ? <ForwardRefusal sentence={refusal} /> : null}
      {files !== null ? <FilesNote sentence={files} /> : null}
      {scheduleRefusal !== null ? (
        <SendStatus place="start" sign="clock">
          {scheduleRefusal}
        </SendStatus>
      ) : null}
      {recovery}
    </>
  );
}

/** Whether the letter is kept, said over its foot (`save-note.ts`): the close refusal, the account's refusal, the resumed note. */
export function useLetterSaveLines(ceiling: boolean, hasFrom: boolean) {
  const tc = useText("compose");
  const w = useWriting();
  const { phase, previous } = w.composeSend;
  const sending = previous !== true && (phase === "sending" || sendWaits(phase));
  const sendStatusTakesPrecedence = w.composeLocked !== null || sending || phase === "unverified";
  const moved = useWindowHost()?.current?.kind === "compose";
  const { plan } = w;
  const hasMailbox = Boolean(plan.mutation.mailboxId);
  const canSaveAll = hasMailbox && [plan, plan.cc, plan.bcc].every((line) => line.invalid.length === 0);
  const state = {
    closeRefusal: w.composeCloseRefusal,
    ceiling,
    saveRefused: w.composeSaveRefused,
    resumed: canSaveAll && w.composeResumed && !sendStatusTakesPrecedence && !moved,
    elsewhere: elsewhereForSave(w.composeElsewhere),
  };
  const saved = tc("draftNote");
  const needFiles = requiredMissingAttachments(w.compose);
  const filenames = w.compose.missingAttachmentNames?.join(", ");
  return {
    saving: {
      ...saveLines(state, {
        notSaved: tc("draftNotSaved"),
        resumed: tc("resumedNote"),
        saved: !hasMailbox ? tc("connectToSave") : canSaveAll && !hasFrom ? saved : undefined,
        reattach:
          filenames && !w.compose.holdMissingAttachments
            ? tc("reattachAfterRecovery", { filenames })
            : undefined,
      }),
      /* The letter from last time: nothing went wrong, so it wears no warning. */
      quiet: tc("resumedNote"),
      scheduleRefusal: w.compose.forwardOf ? tc("sendLaterNoForwards") : null,
      recovery:
        needFiles.length === 0 ? null : (
          <MissingFilesNote
            names={needFiles}
            remove={() => w.onComposeFields({ ...w.compose, missingAttachmentNames: undefined })}
          />
        ),
    },
    reassurance: canSaveAll && hasFrom && canReassure(state) ? saved : undefined,
  };
}
