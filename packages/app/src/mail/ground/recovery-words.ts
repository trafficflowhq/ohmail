import type { AbandonedMutation } from "@ohmail/client-engine";
import { useLocale } from "../../text/index.js";

/** Recovery sentences shared by the notice, the review rows and their manual retry results. */
const recoveryWords = {
  en: {
    uncertain: "We couldn’t confirm whether this message was sent. Check Sent before sending it again.",
    noTrash: "This mailbox has no Trash folder. Delete the message in your provider’s mail app.",
    thread: "The original conversation could not be found.",
    forward: "The message you wanted to forward could not be found.",
    reply: "The message you wanted to reply to could not be found.",
    draft: "The draft could not be saved. You can copy your text here.",
  },
  de: {
    uncertain:
      "Es ist unklar, ob diese Nachricht gesendet wurde. Prüfe „Gesendet“, bevor du sie erneut sendest.",
    noTrash: "Dieses Postfach hat keinen Papierkorb. Lösche die Nachricht in der Mail-App deines Anbieters.",
    thread: "Die ursprüngliche Unterhaltung wurde nicht gefunden.",
    forward: "Die Nachricht, die du weiterleiten wolltest, wurde nicht gefunden.",
    reply: "Die Nachricht, auf die du antworten wolltest, wurde nicht gefunden.",
    draft: "Der Entwurf konnte nicht gespeichert werden. Du kannst deinen Text hier kopieren.",
  },
};

export function useRecoveryReason() {
  const words = recoveryWords[useLocale()];
  return (
    kind: AbandonedMutation["mutation"]["kind"],
    error: AbandonedMutation["error"],
    refusedCode?: string | null,
  ) => {
    const key = recoveryReason(kind, error, refusedCode);
    return key && words[key];
  };
}

export function recoveryReason(
  kind: AbandonedMutation["mutation"]["kind"],
  error: AbandonedMutation["error"],
  refusedCode?: string | null,
) {
  if (
    kind === "mail_send" &&
    (refusedCode === "send_unverified" || error.code === "send_unverified" || error.status === 404)
  ) {
    return "uncertain";
  }
  if (kind === "message_delete" && (error.code === "no_trash_folder" || refusedCode === "no_trash_folder")) {
    return "noTrash";
  }
  if (kind !== "draft_save" || (error.code !== "not_found" && error.status !== 404)) return;
  if (error.message === "thread not found") return "thread";
  if (error.message === "forwarded message not found") return "forward";
  if (error.message === "reply target not found") return "reply";
  return "draft";
}
