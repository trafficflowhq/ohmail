import type { EngineMessage } from "@ohmail/wire";
import { FOLDER_OF_VIEW, inverseOfPress, PRESS_THREW } from "@ohmail/client-engine";
import { filingVerdict, moveRetry } from "../engine/filing-report.js";
import { readerMoveRefusal } from "../mail-state/mail-state.js";
import type { ContactChoice } from "./contact-screening.js";
import { reportMove } from "./move-to-place.js";
import { UNDO_MS } from "./undo-window.js";

/**
 * THIS LETTER ALONE GOES WHERE ITS SENDER'S MAIL ALREADY GOES: the place is the sender's as it stands, so no rule is
 * written, changed or asked to walk the past mail. Move's own dispatch, report, sentence and Undo.
 */
export function fileLetterThere(
  input: Pick<ContactChoice, "engine" | "press" | "seedId" | "dest" | "name" | "place" | "t" | "toast"> & {
    advance?(): void;
    restore?(): void;
  },
): void {
  const { engine, press, seedId, dest, name, place, t, toast } = input;
  const reader = engine.verbRead();
  const letter = reader.get<EngineMessage>("message", seedId);
  if (!letter) return;
  const refused = readerMoveRefusal(press.rosterRef.current, [letter.mailboxId ?? ""], press.refusalCopy);
  if (refused !== null) {
    toast(refused);
    return;
  }
  const move = { kind: "move" as const, messageId: letter.id, folder: FOLDER_OF_VIEW[dest] };
  const inverses = [inverseOfPress(reader, move)];
  const reservation = press.reserveUndo();
  const { retry, onSettled } = moveRetry(true);
  const deadline = Date.now() + UNDO_MS;
  const answer = press
    .fileAndRefresh(engine.mutate(move, onSettled ? { onSettled } : {}))
    .then(filingVerdict, () => PRESS_THREW);
  reportMove(input, {
    confirmed: (count) => t("screening.toastMoved", { sender: name, place, count }),
    retry,
    view: dest,
    undone: input.restore ?? (() => {}),
    mail: [move],
    inverses,
    answers: [answer],
    held: { subjects: new Map(), lost: false },
    reservation,
    deadline,
  });
  input.advance?.();
}
