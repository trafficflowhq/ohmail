/**
 * THE SIGNATURE under the letter's text, as its send will seal it: written over in place (the letter keeps the new
 * words), and taken off this letter alone. None is drawn until the account's signatures are known, or when the
 * sender has none. Edit opens it straight into its field. A formatted one that follows the sender opens as its
 * words; it is sent as stored until they are changed, and its Edit says that its formatting then goes. A field
 * written down to nothing stays, empty, so the caret is never taken from under the person: the letter then goes
 * with no signature (the engine's rule, decided at the send), and Remove takes the field away. Until its Edit is
 * pressed it is folded to one line under the text; a cleared field stays open until Done is pressed.
 */
import { useState } from "react";
import type { ComposerProps } from "@ohmail/ui/mail";
import type { SignatureState } from "@ohmail/client-engine";
import { useText } from "../../text/index.js";
import { useWriteBeside, useWriting } from "../above.js";

/** The signature follows the sender until the person writes over it or takes it off. */
const FOLLOWING: SignatureState = { kind: "following" };

/** What the letter does once a signature edit still in its field is handed over. */
export type Going = "send" | "leave";

export function useSignature(
  letter: {
    /** The letter's signature state; undefined: it follows the sender. */
    readonly state: SignatureState | undefined;
    readonly mailboxId: string | null;
    readonly set: (next: SignatureState) => void;
    /** Taking it off this letter, with the report and its Undo the composition already keeps for a discard. */
    readonly remove: () => void;
  },
  go: Readonly<Record<Going, () => void>>,
): { signature: ComposerProps["signature"]; then: (going: Going) => void } {
  const t = useText("write");
  const w = useWriting();
  const beside = useWriteBeside();
  /* Under the text it is one quiet line: its name, its first words, and Edit, which opens it in place. */
  const [open, setOpen] = useState(() => letter.state?.kind === "edited" && !letter.state.text.trim());
  const fold = {
    open,
    edit: t("signature.edit"),
    editName: t("signature.editName"),
    done: t("signature.done"),
    onToggle: () => setOpen((was) => !was),
  };
  const signed =
    w.signatures === "unknown"
      ? null
      : beside.signature(letter.state ?? FOLLOWING, letter.mailboxId, w.signatures);
  const label = t("signature.label");
  const sig = letter.state;
  /* The kit hands the field's words over while they are typed: a send or a leave pressed from inside it goes with
     what is on the screen. */
  const then = (going: Going): void => go[going]();
  const remove = { label: t("signature.remove"), onPress: letter.remove };
  const onChange = (text: string): void => {
    if (text !== (signed?.text ?? "")) letter.set({ kind: "edited", text });
  };
  const written = sig?.kind === "edited" ? sig.text : null;
  /* Written down to nothing: the signer answers none, and the field stays, empty. */
  if (signed === null) {
    if (written === null || written.trim() !== "") return { signature: undefined, then };
    return { signature: { label, text: written, onChange, remove, fold }, then };
  }
  /* A formatted one is written over as its words, at the same press that opens it: the formatting goes with the
     first change, and Edit's name says so. Until then it is sent as it is stored. */
  if (signed.html !== null && (sig === undefined || sig.kind === "following")) {
    const named = { ...fold, editName: t("signature.editFormattedName") };
    return { signature: { label, text: signed.text, onChange, remove, fold: named }, then };
  }
  return { signature: { label, text: signed.text, onChange, remove, fold }, then };
}
